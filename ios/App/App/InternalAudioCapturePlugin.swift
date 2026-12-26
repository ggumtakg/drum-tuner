import Foundation
import UIKit
import AVFoundation
import ReplayKit
import CoreMedia
import AudioToolbox
import Capacitor

private final class JsonDocumentExportDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    private let tempFileURL: URL
    private var completion: ((_ saved: Bool, _ cancelled: Bool) -> Void)?

    init(tempFileURL: URL, completion: @escaping (_ saved: Bool, _ cancelled: Bool) -> Void) {
        self.tempFileURL = tempFileURL
        self.completion = completion
        super.init()
    }

    private func settle(saved: Bool, cancelled: Bool) {
        guard let finish = completion else { return }
        completion = nil
        try? FileManager.default.removeItem(at: tempFileURL)
        finish(saved, cancelled)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        settle(saved: true, cancelled: false)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        settle(saved: false, cancelled: true)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        settle(saved: false, cancelled: true)
    }
}

@objc(InternalAudioCapturePlugin)
public class InternalAudioCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InternalAudioCapturePlugin"
    public let jsName = "InternalAudioCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepScreenOn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveJsonFile", returnType: CAPPluginReturnPromise)
    ]

    private static let defaultSampleRate: Int = 48000
    private static let maxDurationSec: Int = 45

    private let audioQueue = DispatchQueue(label: "com.personal.drumtuner.ios.capture")

    // State protected exclusively by `audioQueue`
    private var pcmSamples: [Int16] = []
    private var sampleRate: Int = InternalAudioCapturePlugin.defaultSampleRate
    private var peakLevel: Double = 0.0
    private var truncated: Bool = false
    private var isCapturing: Bool = false
    private var isStarting: Bool = false
    private var acceptingSamples: Bool = false
    private var autoStopping: Bool = false
    private var stopInFlight: Bool = false
    private var hasCapturedSession: Bool = false
    private var captureStartUptime: TimeInterval = 0.0
    private var lastElapsedSec: Double = 0.0
    private var pendingStopCompletions: [() -> Void] = []

    // State accessed exclusively on `DispatchQueue.main`
    private var activeDocumentDelegate: JsonDocumentExportDelegate?

    deinit {
        #if !targetEnvironment(simulator)
        DispatchQueue.main.async {
            let recorder = RPScreenRecorder.shared()
            if recorder.isRecording {
                recorder.stopCapture { _ in }
            }
        }
        #endif
    }

    @objc func isSupported(_ call: CAPPluginCall) {
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        #if targetEnvironment(simulator)
        call.resolve([
            "supported": false,
            "sdkInt": major
        ])
        #else
        DispatchQueue.main.async {
            let supported = RPScreenRecorder.shared().isAvailable
            call.resolve([
                "supported": supported,
                "sdkInt": major
            ])
        }
        #endif
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        #if targetEnvironment(simulator)
        let snapshot = audioQueue.sync { () -> (capturing: Bool, elapsed: Double) in
            return (self.isCapturing, self.lastElapsedSec)
        }
        call.resolve([
            "isCapturing": snapshot.capturing,
            "elapsedSec": snapshot.elapsed,
            "maxDurationSec": Self.maxDurationSec
        ])
        #else
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve([
                    "isCapturing": false,
                    "elapsedSec": 0.0,
                    "maxDurationSec": Self.maxDurationSec
                ])
                return
            }
            let recorderRecording = RPScreenRecorder.shared().isRecording
            let snapshot = self.audioQueue.sync { () -> (capturing: Bool, elapsed: Double) in
                if self.isCapturing && !self.isStarting && !self.stopInFlight && !recorderRecording {
                    let duration = Double(self.pcmSamples.count) / Double(max(1, self.sampleRate))
                    self.lastElapsedSec = (duration * 100.0).rounded() / 100.0
                    self.isCapturing = false
                    self.acceptingSamples = false
                    return (false, self.lastElapsedSec)
                }
                if self.isCapturing {
                    let raw = max(
                        0.0,
                        min(Double(Self.maxDurationSec), ProcessInfo.processInfo.systemUptime - self.captureStartUptime)
                    )
                    let rounded = (raw * 100.0).rounded() / 100.0
                    return (true, rounded)
                }
                return (false, self.lastElapsedSec)
            }
            call.resolve([
                "isCapturing": snapshot.capturing,
                "elapsedSec": snapshot.elapsed,
                "maxDurationSec": Self.maxDurationSec
            ])
        }
        #endif
    }

    @objc func startCapture(_ call: CAPPluginCall) {
        #if targetEnvironment(simulator)
        call.reject("iOS 시뮬레이터에서는 앱 내 오디오 캡처를 지원하지 않습니다.")
        #else
        startDeviceCapture(call)
        #endif
    }

    private func startDeviceCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }

            let recorder = RPScreenRecorder.shared()
            guard recorder.isAvailable else {
                call.reject("이 기기에서는 화면/오디오 기록(ReplayKit)을 사용할 수 없습니다.")
                return
            }

            let currentlyRecording = recorder.isRecording
            let canStart = self.audioQueue.sync { () -> Bool in
                if self.isCapturing || self.isStarting || self.stopInFlight || currentlyRecording {
                    return false
                }
                self.isStarting = true
                self.isCapturing = false
                self.acceptingSamples = true
                self.autoStopping = false
                self.hasCapturedSession = false
                self.pcmSamples.removeAll(keepingCapacity: false)
                self.pcmSamples.reserveCapacity(Self.defaultSampleRate * 8)
                self.sampleRate = Self.defaultSampleRate
                self.peakLevel = 0.0
                self.truncated = false
                self.captureStartUptime = 0.0
                self.lastElapsedSec = 0.0
                return true
            }

            guard canStart else {
                call.reject("이미 오디오 캡처가 진행 중입니다.")
                return
            }

            recorder.isMicrophoneEnabled = false

            recorder.startCapture(
                handler: { [weak self] sampleBuffer, sampleType, error in
                    guard error == nil, sampleType == .audioApp else {
                        return
                    }
                    self?.handleAppAudioSampleBuffer(sampleBuffer)
                },
                completionHandler: { [weak self] error in
                    guard let self = self else { return }
                    if let error = error {
                        self.audioQueue.async {
                            self.isStarting = false
                            self.isCapturing = false
                            self.acceptingSamples = false
                            self.autoStopping = false
                            self.hasCapturedSession = false
                            self.pcmSamples.removeAll(keepingCapacity: false)
                            self.peakLevel = 0.0
                            self.truncated = false
                        }
                        call.reject("오디오 캡처 권한이 거부되었거나 시작할 수 없습니다: \(error.localizedDescription)")
                        return
                    }

                    let startedRate = self.audioQueue.sync { () -> Int in
                        self.isStarting = false
                        self.isCapturing = true
                        self.hasCapturedSession = true
                        self.captureStartUptime = ProcessInfo.processInfo.systemUptime
                        return self.sampleRate
                    }

                    call.resolve([
                        "started": true,
                        "sampleRate": startedRate,
                        "maxDurationSec": Self.maxDurationSec
                    ])
                }
            )
        }
    }

    @objc func stopCapture(_ call: CAPPluginCall) {
        audioQueue.async { [weak self] in
            guard let self = self else { return }
            self.requestRecorderStopOnQueue { [weak self] in
                guard let self = self else { return }
                guard self.hasCapturedSession || !self.pcmSamples.isEmpty else {
                    call.reject("수집된 내부 오디오 캡처 데이터가 없습니다.")
                    return
                }

                let collectedSamples = self.pcmSamples
                let collectedRate = max(1, self.sampleRate)
                let collectedPeak = min(1.0, max(0.0, self.peakLevel))
                let collectedTruncated = self.truncated

                self.pcmSamples.removeAll(keepingCapacity: false)
                self.peakLevel = 0.0
                self.truncated = false
                self.hasCapturedSession = false

                let durationSec = Double(collectedSamples.count) / Double(collectedRate)
                let wavData = Self.buildPcm16MonoWavData(
                    samples: collectedSamples,
                    sampleRate: collectedRate
                )
                let wavBase64 = wavData.base64EncodedString()

                call.resolve([
                    "wavBase64": wavBase64,
                    "sampleRate": collectedRate,
                    "durationSec": durationSec,
                    "peakLevel": collectedPeak,
                    "truncated": collectedTruncated
                ])
            }
        }
    }

    @objc func setKeepScreenOn(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve(["enabled": enabled])
        }
    }

    @objc func saveJsonFile(_ call: CAPPluginCall) {
        let rawName = (call.getString("filename") ?? "drum-tuner-backup.json")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let candidateName = rawName.isEmpty ? "drum-tuner-backup.json" : rawName
        var safeName = candidateName
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "..", with: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if safeName.isEmpty {
            safeName = "drum-tuner-backup.json"
        }
        if !safeName.lowercased().hasSuffix(".json") {
            safeName += ".json"
        }

        let content = call.getString("content") ?? ""
        if content.isEmpty {
            call.reject("저장할 백업 데이터가 비어 있습니다.")
            return
        }

        let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
        do {
            try content.write(to: tempURL, atomically: true, encoding: .utf8)
        } catch {
            call.reject("백업 파일을 생성하지 못했습니다: \(error.localizedDescription)")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                try? FileManager.default.removeItem(at: tempURL)
                return
            }

            if self.activeDocumentDelegate != nil {
                try? FileManager.default.removeItem(at: tempURL)
                call.reject("파일 저장 창이 이미 열려 있습니다.")
                return
            }

            guard var presenter = self.bridge?.viewController else {
                try? FileManager.default.removeItem(at: tempURL)
                call.reject("백업 파일 저장 화면을 열 수 없습니다.")
                return
            }
            while let presented = presenter.presentedViewController {
                presenter = presented
            }

            let picker = UIDocumentPickerViewController(forExporting: [tempURL], asCopy: true)
            let delegate = JsonDocumentExportDelegate(tempFileURL: tempURL) { [weak self] saved, cancelled in
                DispatchQueue.main.async {
                    self?.activeDocumentDelegate = nil
                    call.resolve([
                        "saved": saved,
                        "cancelled": cancelled
                    ])
                }
            }
            self.activeDocumentDelegate = delegate
            picker.delegate = delegate
            picker.presentationController?.delegate = delegate
            presenter.present(picker, animated: true)
        }
    }

    // MARK: - ReplayKit Sample Extraction & Lifecycle

    private func handleAppAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard CMSampleBufferDataIsReady(sampleBuffer) else {
            return
        }
        let numFrames = CMSampleBufferGetNumSamples(sampleBuffer)
        guard numFrames > 0 else {
            return
        }
        guard let extracted = Self.extractMonoPcm16Samples(from: sampleBuffer, totalFrames: numFrames),
              !extracted.samples.isEmpty else {
            return
        }

        audioQueue.async { [weak self] in
            guard let self = self, self.acceptingSamples else {
                return
            }

            if self.pcmSamples.isEmpty && extracted.sampleRate > 0 {
                self.sampleRate = extracted.sampleRate
            }

            let maxSamples = self.sampleRate * Self.maxDurationSec
            let remaining = maxSamples - self.pcmSamples.count

            if remaining > 0 {
                if extracted.samples.count <= remaining {
                    self.pcmSamples.append(contentsOf: extracted.samples)
                    if extracted.peakLevel > self.peakLevel {
                        self.peakLevel = extracted.peakLevel
                    }
                } else {
                    let slice = extracted.samples.prefix(remaining)
                    self.pcmSamples.append(contentsOf: slice)
                    var slicePeak = self.peakLevel
                    for sample in slice {
                        let absSample = sample == Int16.min ? 32768 : abs(Int(sample))
                        let norm = min(1.0, Double(absSample) / 32767.0)
                        if norm > slicePeak {
                            slicePeak = norm
                        }
                    }
                    self.peakLevel = slicePeak
                }
            }

            if self.pcmSamples.count >= maxSamples {
                self.truncated = true
                self.acceptingSamples = false
                if !self.autoStopping {
                    self.autoStopping = true
                    self.requestRecorderStopOnQueue(completion: nil)
                }
            }
        }
    }

    private func requestRecorderStopOnQueue(completion: (() -> Void)?) {
        if let completion = completion {
            pendingStopCompletions.append(completion)
        }
        acceptingSamples = false
        guard !stopInFlight else {
            return
        }
        stopInFlight = true

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            #if targetEnvironment(simulator)
            self.completeRecorderStop()
            #else
            let recorder = RPScreenRecorder.shared()
            if recorder.isRecording {
                recorder.stopCapture { [weak self] _ in
                    self?.completeRecorderStop()
                }
            } else {
                self.completeRecorderStop()
            }
            #endif
        }
    }

    private func completeRecorderStop() {
        audioQueue.async { [weak self] in
            guard let self = self else { return }
            let duration = Double(self.pcmSamples.count) / Double(max(1, self.sampleRate))
            self.lastElapsedSec = (duration * 100.0).rounded() / 100.0
            self.isCapturing = false
            self.isStarting = false
            self.acceptingSamples = false
            self.autoStopping = false
            self.stopInFlight = false

            let callbacks = self.pendingStopCompletions
            self.pendingStopCompletions.removeAll()
            for callback in callbacks {
                callback()
            }
        }
    }

    private struct ExtractedPcmBatch {
        let samples: [Int16]
        let sampleRate: Int
        let peakLevel: Double
    }

    private static func readSampleAsNormalizedFloat(
        from bytes: UnsafePointer<UInt8>,
        byteOffset: Int,
        bitsPerChannel: Int,
        isFloat: Bool,
        isBigEndian: Bool
    ) -> Float {
        if bitsPerChannel == 32 {
            let b0 = UInt32(bytes[byteOffset])
            let b1 = UInt32(bytes[byteOffset + 1])
            let b2 = UInt32(bytes[byteOffset + 2])
            let b3 = UInt32(bytes[byteOffset + 3])
            let raw: UInt32 = isBigEndian
                ? ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
                : (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
            if isFloat {
                let value = Float(bitPattern: raw)
                guard value.isFinite else { return 0.0 }
                return max(-1.0, min(1.0, value))
            } else {
                let signed = Int32(bitPattern: raw)
                return max(-1.0, min(1.0, Float(Double(signed) / 2147483648.0)))
            }
        } else if bitsPerChannel == 16 && !isFloat {
            let b0 = UInt16(bytes[byteOffset])
            let b1 = UInt16(bytes[byteOffset + 1])
            let raw: UInt16 = isBigEndian ? ((b0 << 8) | b1) : (b0 | (b1 << 8))
            let signed = Int16(bitPattern: raw)
            return max(-1.0, min(1.0, Float(signed) / 32768.0))
        }
        return 0.0
    }

    private static func extractMonoPcm16Samples(
        from sampleBuffer: CMSampleBuffer,
        totalFrames: Int
    ) -> ExtractedPcmBatch? {
        guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
            return nil
        }

        let asbd = asbdPtr.pointee
        guard asbd.mFormatID == kAudioFormatLinearPCM else {
            return nil
        }

        let formatFlags = UInt32(asbd.mFormatFlags)
        let isFloat = (formatFlags & UInt32(kAudioFormatFlagIsFloat)) != 0
        let isBigEndian = (formatFlags & UInt32(kAudioFormatFlagIsBigEndian)) != 0
        let isNonInterleaved = (formatFlags & UInt32(kAudioFormatFlagIsNonInterleaved)) != 0
        let bitsPerChannel = Int(asbd.mBitsPerChannel)
        let channelsPerFrame = max(1, Int(asbd.mChannelsPerFrame))

        guard (bitsPerChannel == 16 && !isFloat) || bitsPerChannel == 32 else {
            return nil
        }
        let bytesPerSample = bitsPerChannel / 8

        var bufferListSizeNeeded: Int = 0
        let sizeStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &bufferListSizeNeeded,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferStructureAllocator: kCFAllocatorDefault,
            blockBufferBlockAllocator: kCFAllocatorDefault,
            flags: 0,
            blockBufferOut: nil
        )
        guard sizeStatus == noErr,
              bufferListSizeNeeded >= MemoryLayout<AudioBufferList>.size else {
            return nil
        }

        let rawBufferList = UnsafeMutableRawPointer.allocate(
            byteCount: bufferListSizeNeeded,
            alignment: MemoryLayout<AudioBufferList>.alignment
        )
        defer {
            rawBufferList.deallocate()
        }
        let audioBufferListPtr = rawBufferList.bindMemory(to: AudioBufferList.self, capacity: 1)

        var retainedBlockBuffer: CMBlockBuffer?
        let listStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: audioBufferListPtr,
            bufferListSize: bufferListSizeNeeded,
            blockBufferStructureAllocator: kCFAllocatorDefault,
            blockBufferBlockAllocator: kCFAllocatorDefault,
            flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
            blockBufferOut: &retainedBlockBuffer
        )
        guard listStatus == noErr else {
            return nil
        }

        return withExtendedLifetime(retainedBlockBuffer) { () -> ExtractedPcmBatch? in
            let buffers = UnsafeMutableAudioBufferListPointer(audioBufferListPtr)
            guard !buffers.isEmpty else {
                return nil
            }

            var monoSamples: [Int16] = []
            monoSamples.reserveCapacity(totalFrames)
            var peak: Double = 0.0

            if isNonInterleaved {
                var planes: [(ptr: UnsafePointer<UInt8>, frames: Int)] = []
                planes.reserveCapacity(buffers.count)
                for buf in buffers {
                    guard let mData = buf.mData, buf.mDataByteSize > 0 else { continue }
                    let planeFrames = Int(buf.mDataByteSize) / bytesPerSample
                    if planeFrames > 0 {
                        planes.append((
                            ptr: UnsafeRawPointer(mData).assumingMemoryBound(to: UInt8.self),
                            frames: planeFrames
                        ))
                    }
                }
                guard !planes.isEmpty else {
                    return nil
                }

                var frameCount = totalFrames
                for plane in planes where plane.frames < frameCount {
                    frameCount = plane.frames
                }
                guard frameCount > 0 else {
                    return nil
                }

                let invChannels = 1.0 / Float(planes.count)
                for frameIdx in 0..<frameCount {
                    let byteOffset = frameIdx * bytesPerSample
                    var sum: Float = 0.0
                    for plane in planes {
                        sum += readSampleAsNormalizedFloat(
                            from: plane.ptr,
                            byteOffset: byteOffset,
                            bitsPerChannel: bitsPerChannel,
                            isFloat: isFloat,
                            isBigEndian: isBigEndian
                        )
                    }
                    let mono = max(-1.0, min(1.0, sum * invChannels))
                    let absLevel = Double(abs(mono))
                    if absLevel > peak {
                        peak = absLevel
                    }
                    monoSamples.append(Int16((mono * 32767.0).rounded()))
                }
            } else {
                var remainingFrames = totalFrames
                for buf in buffers {
                    guard remainingFrames > 0, let mData = buf.mData, buf.mDataByteSize > 0 else {
                        continue
                    }
                    let bufChannels = Int(buf.mNumberChannels) > 0 ? Int(buf.mNumberChannels) : channelsPerFrame
                    let minStride = bufChannels * bytesPerSample
                    let asbdStride = Int(asbd.mBytesPerFrame)
                    let frameStride = asbdStride >= minStride ? asbdStride : minStride
                    guard frameStride > 0 else { continue }

                    let availableFrames = Int(buf.mDataByteSize) / frameStride
                    let frameCount = min(remainingFrames, availableFrames)
                    guard frameCount > 0 else { continue }

                    let bytesPtr = UnsafeRawPointer(mData).assumingMemoryBound(to: UInt8.self)
                    let invChannels = 1.0 / Float(bufChannels)

                    for frameIdx in 0..<frameCount {
                        let frameBase = frameIdx * frameStride
                        var sum: Float = 0.0
                        for ch in 0..<bufChannels {
                            sum += readSampleAsNormalizedFloat(
                                from: bytesPtr,
                                byteOffset: frameBase + ch * bytesPerSample,
                                bitsPerChannel: bitsPerChannel,
                                isFloat: isFloat,
                                isBigEndian: isBigEndian
                            )
                        }
                        let mono = max(-1.0, min(1.0, sum * invChannels))
                        let absLevel = Double(abs(mono))
                        if absLevel > peak {
                            peak = absLevel
                        }
                        monoSamples.append(Int16((mono * 32767.0).rounded()))
                    }
                    remainingFrames -= frameCount
                }
            }

            guard !monoSamples.isEmpty else {
                return nil
            }

            let detectedRate = asbd.mSampleRate > 0
                ? Int(asbd.mSampleRate.rounded())
                : Self.defaultSampleRate

            return ExtractedPcmBatch(
                samples: monoSamples,
                sampleRate: detectedRate,
                peakLevel: min(1.0, peak)
            )
        }
    }

    // MARK: - RIFF/WAVE PCM16 Mono Encoder

    private static func buildPcm16MonoWavData(samples: [Int16], sampleRate: Int) -> Data {
        let safeSampleRate = UInt32(max(1, sampleRate))
        let numChannels: UInt16 = 1
        let bitsPerSample: UInt16 = 16
        let bytesPerSample: UInt16 = bitsPerSample / 8
        let blockAlign: UInt16 = numChannels * bytesPerSample
        let byteRate: UInt32 = safeSampleRate * UInt32(blockAlign)
        let dataByteCount = samples.count * Int(bytesPerSample)
        let riffChunkSize = UInt32(36 + dataByteCount)
        let dataChunkSize = UInt32(dataByteCount)

        var wav = Data(capacity: 44 + dataByteCount)

        func appendUInt16LE(_ value: UInt16) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { wav.append(contentsOf: $0) }
        }

        func appendUInt32LE(_ value: UInt32) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { wav.append(contentsOf: $0) }
        }

        // RIFF header (12 bytes)
        wav.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendUInt32LE(riffChunkSize)
        wav.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"

        // fmt subchunk (24 bytes)
        wav.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        appendUInt32LE(16)
        appendUInt16LE(1) // AudioFormat = 1 (PCM)
        appendUInt16LE(numChannels)
        appendUInt32LE(safeSampleRate)
        appendUInt32LE(byteRate)
        appendUInt16LE(blockAlign)
        appendUInt16LE(bitsPerSample)

        // data subchunk (8 bytes + PCM16 LE samples)
        wav.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendUInt32LE(dataChunkSize)

        if !samples.isEmpty {
            #if _endian(little)
            samples.withUnsafeBytes { rawBuffer in
                if let base = rawBuffer.baseAddress {
                    wav.append(base.assumingMemoryBound(to: UInt8.self), count: rawBuffer.count)
                }
            }
            #else
            for sample in samples {
                var le = sample.littleEndian
                withUnsafeBytes(of: &le) { wav.append(contentsOf: $0) }
            }
            #endif
        }

        return wav
    }
}
