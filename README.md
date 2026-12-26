# 드럼 튜너 (Drum Tuner)

휴대폰 마이크를 이용해 드럼 헤드의 목표 주파수를 맞추는 개인용 드럼 튜너 **PWA(웹앱) · Android & iOS 앱**입니다.  
합주실처럼 주변 악기 소리나 대화 소음이 섞이는 환경에서도 드럼 타격음을 안정적으로 판별할 수 있도록 소음 억제 파이프라인을 적용했습니다.

**[🌐 웹앱 바로 실행 (iPhone · PC)](https://ggumtakg.github.io/drum-tuner/)** · **[📦 최신 APK / IPA 다운로드](https://github.com/ggumtakg/drum-tuner/releases/latest)** · **[🤖 Android 설치 안내](#android-apk-설치-방법)** · **[🍎 iOS 설치 안내](#ios-설치-방법)**

> **오픈소스 · 권한 안심 안내**
> - 본 프로젝트는 전체 소스 코드가 공개된 **오픈소스([MIT License](./LICENSE)) 앱**이며, 자체 외부 서버 전송이나 사용자 데이터 수집이 전혀 없습니다. (네트워크 연결은 GitHub 공식 공개 Releases API를 통한 새 버전 알림 확인 및 분석 탭의 공식 YouTube 임베드 재생(iOS 앱은 본 저장소 GitHub Pages 정적 릴레이 경유)에만 사용되며, 오프라인 환경에서도 모든 튜닝 기능이 그대로 동작합니다.)
> - 모바일 앱의 유튜브 구간 분석 시 표시되는 Android **"화면 공유/녹화"**(`AudioPlaybackCapture`) 및 iOS **"화면 기록"**(`ReplayKit`) 권한 창은 각 OS 정책상 앱 내부 오디오 캡처가 동일한 시스템 권한 창을 공유하기 때문입니다. 화면 영상은 일절 캡처·저장하지 않으며, 앱 내에서 재생되는 오디오만 분석 후 즉시 메모리에서 폐기합니다.

## 앱 화면 미리보기

| 센터 조율 & 양면 게이지 | 8러그 별 패턴 균등 조율 | 드럼셋 음정·레조 계산기 | 유튜브·오디오 주파수 분석 |
| :---: | :---: | :---: | :---: |
| <img src="./docs/screenshots/01-tuner-center.png" alt="센터 조율 및 양면 아크 게이지 화면" width="200" /> | <img src="./docs/screenshots/02-lug-equalizer.png" alt="8러그 별 패턴 원형 균등 조율 화면" width="200" /> | <img src="./docs/screenshots/03-kit-calculator.png" alt="드럼셋 음정 간격 및 하피 자동 계산기 화면" width="200" /> | <img src="./docs/screenshots/04-audio-analyze.png" alt="유튜브 구간 및 오디오 드럼 주파수 분석 화면" width="200" /> |
| 180° 아크 다이얼 · 상/하피 분리 · 타격 이력 | 대각선 별 패턴 순회 · 러그별 조임/풀기 안내 | 기통별 음정 간격 · 하피 성향 산출 · 연속 시연 | 킥·스네어·탐 주파수 추출 · 미리듣기 · 튜너 적용 |

## 핵심 기능

- **3모드 튜너 (`센터 조율 · 자유 측정 · 러그 균등`) & 180° 반원 아크 다이얼**:
  - **센터 조율**: `30~600 Hz` 목표 주파수와 허용 오차(`±0.2~5.0 Hz`, 기본 `±1.0 Hz`) 대비 현재 측정 주파수·음계·편차를 180° 반원 아크 다이얼 게이지로 표시합니다.
  - **자유 측정**: 목표 주파수에 얽매이지 않고 현재 드럼 헤드의 기본음과 음계를 자유롭게 탐색한 뒤, 원탭으로 **실측값을 목표 주파수로 고정**해 센터 조율로 바로 전환할 수 있습니다.
  - **타격 분석 브리핑**: 최근 5회 타격 주파수 이력 칩과 **접이식 배음(Overtone) 피크 목록**으로 타격 일관성과 배음 분포를 함께 확인할 수 있습니다.
- **러그 균등 조율 (Lug Equalizer)**:
  - `4 / 5 / 6 / 8 / 10` 러그 구성을 지원하는 원형 다이어그램과 **대각선 별 패턴(Star Pattern)** 자동 순회로 각 러그 앞 엣지 피치를 차례대로 측정합니다.
  - 평균 또는 러그 1 기준 편차(`조임 ▲ / 풀기 ▼ / 균등`)와 기준 대비 최대 편차(`±Hz`), 직전 타격 되돌리기(Undo)를 제공하며, 엣지 배음 측정에 최적화된 **`45~850 Hz` 광대역** 및 기준 확보 시 **`±35%` 집중 대역 필터**를 적용합니다.
- **음계 입력·선택 (Note → Hz)**: `C#`, `C#3`, `Db3`, `A2` 등 음이름을 직접 입력하거나 음이름·옥타브 드롭다운을 선택하면 A4=440 Hz 평균율 기준의 목표 주파수로 즉시 설정됩니다. (옥타브 생략 시 현재 옥타브 기준 유효 범위로 자동 맞춤)
- **연속 기준음 듣기**: 설정한 목표 음/주파수를 정지(`■ 정지`) 버튼을 누를 때까지 연속 재생합니다. 재생 중 Hz·음계·드럼을 바꾸면 실시간으로 부드럽게 추종하며, `160 Hz` 미만 저음역은 휴대폰 스피커 가청성을 위해 미세 배음을 보강합니다.
- **단일/양면(상피·하피) 분리 조율 & 타격 미리듣기**: 스네어·탐·킥 등 모든 프리셋에서 상피(Batter)와 하피(Reso) 목표 주파수를 따로 설정하고 원탭 전환할 수 있습니다. 양면 뮤트 해제 결합 타격음과 **스네어 스트랜드(ON/OFF, 3단계 장력)** 를 물리 합성으로 바로 들으며 비교할 수 있습니다.
- **드럼셋 음정 간격 & 레조 성향 자동 계산기 + 인치별 권장 음역**:
  - **인치별 권장 음역**: 프리셋 추가·수정 시 스네어·탐·킥 크기(인치)별 권장 상·하피 주파수 칩으로 빠르게 기준점을 잡을 수 있습니다.
  - **드럼셋 자동 계산기**: `4 / 5 / 6기통` 구성과 최저 플로어탐 기준음(직접 입력·추천값 또는 직전 실측값 반영), 탐 간 음정 간격(`단3도 · 장3도 · 완전4도 · 완전5도`), 하피(Reso) 울림 성향(`단일 헤드 · 상·하피 동일 · 하피 높게(+단3도) · 하피 낮게(-단2도)`)을 선택하면 전체 드럼 프리셋과 순차 조율 드럼셋을 한 번에 계산·미리듣기(연속 시연 포함)·생성합니다.
- **앱 내 유튜브 구간 분석 & 오디오 파일 분석**:
  - Android 앱(Android 10 이상, `AudioPlaybackCapture`) 및 **iOS 네이티브 앱(`.ipa`, iOS 15 이상, `ReplayKit` 내부 오디오 캡처)** 의 `분석` 탭에서 유튜브 링크를 붙여넣어 앱 안의 공식 플레이어로 원하는 드럼 구간을 재생하면서 **`● 이 구간 소리 캡처 시작` → `■ 캡처 중지 및 분석`** 으로 원음 내부 오디오(최대 45초)를 바로 분석해 킥/탐/스네어 추정 주파수를 추출·미리듣기·튜너 적용·프리셋 저장할 수 있습니다.
  - 저역 킥(`30~105 Hz`) 전용 파이프라인과 중·고역 스네어/탐(`95~500 Hz`) 이중 파이프라인, 심벌(하이햇·라이드·크래시) 오분류 차단, 드럼별 클러스터 정밀화 및 자동 음량 정규화(Auto-Normalize, 미디어 볼륨 1칸 저볼륨 대응·완전 음소거 차단)를 적용해 동시 타격(킥+스네어/심벌)과 짧은 뮤트 킥에서도 기본 주파수를 안정적으로 분리·추정합니다.
  - `.mp3`/`.wav`/`.m4a` 오디오 파일 오프라인 분석과 PC용 `npm run analyze:yt` CLI 도구도 함께 지원합니다.
- **주변 소음 대응 DSP 파이프라인**
  - **2초 주변 소음 자동 캘리브레이션**: 2초간 주변 악기·대화 소음 레벨을 수집해 상위 95백분위수(P95) 기준으로 권장 노이즈 게이트(`+10 dB` 헤드룸)를 자동 설정합니다.
  - **트랜지언트(타격) 판별**: 순간 에너지 상승과 어택 기울기를 검증해 지속적인 배경 소음을 거르고 실제 타격만 포착합니다.
  - **피치 일관성 검증**: 타격 후 안정화 구간을 거친 분석 창에서 서브 윈도우 간 피치 일관성과 신뢰도를 교차 검증하며, 과입력(클리핑)도 별도로 안내합니다.
  - **목표 주파수 대역 필터**: 목표 주파수 주변(`±15~80%`, 기본 `±40%`)만 통과시키는 캐스케이드 대역 통과(Band-pass) 필터로 다른 대역의 악기 간섭을 줄입니다.
- **측정·캡처 중 화면 꺼짐 방지 (Wake Lock)**: 마이크 측정이나 내부 오디오 캡처가 활성화된 동안 Web Screen Wake Lock과 모바일 네이티브 화면 유지(Android `FLAG_KEEP_SCREEN_ON` · iOS `isIdleTimerDisabled`)를 연동해 조율 중 화면이 꺼지지 않게 유지(`화면유지` 배지 표시)하고, 중지 시 즉시 해제합니다.
- **프리셋 · 드럼셋 순차 조율 · 오프라인 JSON 백업/복원**:
  - 최초 실행 시 실전 12평균율 정음(`A4=440Hz`) 기준의 인치별 5대 표준 프리셋(`22" 킥 · 16" 플로어탐 · 12"/10" 랙탐 · 14" 양면 스네어`)과 **`표준 5기통 드럼셋` / `표준 4기통 드럼셋`**이 기본 세팅되어 즉시 조율을 시작할 수 있으며, 자주 쓰는 프리셋과 드럼셋을 자유롭게 저장·관리할 수 있습니다.
  - 계정이나 서버 없이 전체 프리셋·드럼셋을 **JSON 파일 저장(Android 시스템 파일 저장 창 · iOS 파일(Files) 앱 저장 시트 지원) 또는 클립보드 복사**로 내보내고, **기존 목록에 병합(Merge)** 하거나 **전체 덮어쓰기(Replace)** 로 복원할 수 있습니다.
  - `vite-plugin-pwa` 정적 자산 캐싱과 `localStorage` 영속 저장을 통해 완전 오프라인 환경에서도 그대로 동작합니다.
- **인앱 실전 튜닝 가이드 (`?`)**: 튜너 상단 `? 가이드` 버튼에서 휴대폰 마이크 배치, 반대편 헤드 뮤트, 러그 별 패턴 순서, 상·하피 피치 비율에 따른 서스테인 조절 요령을 바로 확인할 수 있습니다.
- **GitHub 새 버전 업데이트 알림**: 새 정식 릴리즈가 올라오면 상단 배너로 알려주며(플랫폼별 원탭 APK / IPA 다운로드 또는 릴리즈 이동, 이번 버전 닫기 지원), `? 가이드` 창에서도 현재 버전 확인 및 수동 업데이트 확인이 가능합니다.

## 플랫폼별 설치 · 기능 비교

| 구분 | Android 앱 (`drum-tuner.apk`) | iOS 홈 화면 웹앱 (PWA · 일반 추천) | iOS 네이티브 앱 (`drum-tuner-ios-unsigned.ipa`) |
| :--- | :--- | :--- | :--- |
| **설치 방법** | APK 다운로드 후 바로 설치 | Safari 공유 → 홈 화면에 추가 | PC·Mac Sideloadly·AltStore 자가 서명 |
| **만료 · 갱신** | 영구 유지 (덮어쓰기 업데이트) | 영구 유지 (자동 업데이트) | 무료 Apple ID 정책상 7일 갱신 |
| **튜너 · 러그 · 계산기 · 오디오 파일 분석** | 전체 지원 | 전체 지원 | 전체 지원 |
| **아이폰 무음 스위치 영향** | 해당 없음 | 옆면 무음 스위치 해제 시 소리 출력 | 무음 스위치 켜져 있어도 스피커 출력 |
| **앱 내 유튜브 구간 직접 오디오 캡처** | 지원 (Android 10+) | 미지원 (오디오 파일 업로드 이용) | 지원 (iOS 15+, 앱 화면 포그라운드 유지) |
| **JSON 백업 파일 저장** | 시스템 파일 저장 창 | 브라우저 다운로드 · 클립보드 복사 | iOS 파일(Files) · iCloud Drive 시트 |

## Android APK 설치 방법

1. [GitHub Releases (최신 릴리즈)](https://github.com/ggumtakg/drum-tuner/releases/latest)에서 **`drum-tuner.apk`** 파일을 다운로드합니다. (Android 7.0 / API 24 이상 지원)
2. Android 기기에서 다운로드한 APK를 실행해 설치합니다. 최초 설치 시 기기 설정에서 **"출처를 알 수 없는 앱 설치"** 허용이 필요할 수 있습니다.
   - **삼성 갤럭시(One UI 6+) 설치 팁**: APK 설치가 차단될 경우 **`설정 → 보안 및 개인정보 보호 → 보안 위험 자동 차단`** 을 잠시 끄고 설치해 주세요. Play 프로텍트 경고가 뜨면 **`세부정보 더보기 → 무시하고 설치`** 를 선택하면 설치할 수 있습니다.
   - **업데이트 시**: 기존 앱을 삭제할 필요 없이 새 버전 APK를 그대로 덮어쓰기 설치하면 저장된 프리셋과 드럼셋이 그대로 유지됩니다.
3. 앱을 처음 실행하고 마이크를 켜면 나타나는 **마이크 권한 요청을 허용**해 주세요.
4. **합주실 사용 팁**: 주변에 다른 악기 소리나 대화가 있을 때는 드럼 타격을 잠시 멈춘 상태에서 상단 **소음 · 튜닝 설정 → `주변 소음 측정 (2초)`**을 먼저 실행하면, 현장 소음에 맞춘 노이즈 게이트가 자동으로 적용됩니다.

## iOS 설치 방법

iPhone / iPad에서는 Apple 유료 개발자 프로그램($99/년) 없이 아래 두 가지 무료 방식 중 원하는 방법으로 바로 사용할 수 있습니다.

### 1. 무료 웹앱(PWA) 홈 화면 추가 — 일반 사용자 추천 (PC 불필요 · 만료 없음)

1. iPhone 또는 iPad의 **Safari** 브라우저에서 **`https://ggumtakg.github.io/drum-tuner/`** 에 접속합니다.
2. 화면 하단(또는 상단)의 **공유(`□↑`)** 버튼을 누른 뒤 **`홈 화면에 추가`** 를 선택합니다.
3. 홈 화면에 생성된 **`드럼 튜너`** 아이콘으로 실행하고 마이크 권한을 허용하면 독립된 전체 화면 앱으로 동작합니다.
   - PC 연결이나 7일 서명 갱신 없이 영구 무료로 사용할 수 있으며, 3모드 튜너·러그 균등 조율·기준음/타격 미리듣기·드럼셋 계산기·오디오 파일(`.mp3`/`.wav`/`.m4a`) 분석·오프라인 백업/복원을 모두 지원합니다. (웹/PWA 환경에서는 iOS 브라우저 보안 정책상 앱 내 유튜브 직접 오디오 캡처만 제외됩니다.)
   - **무음 스위치 주의**: 아이폰 옆면 하드웨어 벨소리/무음 스위치가 무음으로 되어 있으면 Safari/PWA 정책상 기준음·타격 미리듣기 소리가 나지 않으므로, 소리 재생 시에는 무음 스위치를 해제해 주세요.

### 2. 미서명 `.ipa` 사이드로딩 설치 — 유튜브 내부 오디오 캡처 지원

1. [GitHub Releases (최신 릴리즈)](https://github.com/ggumtakg/drum-tuner/releases/latest)에서 **`drum-tuner-ios-unsigned.ipa`** 파일을 다운로드합니다. (iOS 15.0 이상 지원)
2. PC/Mac의 **[Sideloadly](https://sideloadly.io/)** 또는 **[AltStore](https://altstore.io/) / [SideStore](https://sidestore.io/)** 에 `drum-tuner-ios-unsigned.ipa`를 불러와 본인의 **무료 Apple ID**로 자가 서명(Self-Sign)하여 기기에 설치합니다.
3. 최초 설치 시 iPhone/iPad **`설정 → 일반 → VPN 및 기기 관리`** 에서 본인 Apple ID 개발자 앱을 **신뢰(Trust)** 하고, iOS 16 이상에서는 **`설정 → 개인정보 보호 및 보안 → 개발자 모드`** 를 활성화해 주세요.
   - 무료 Apple ID 자가 서명 앱은 Apple 정책상 7일마다 갱신이 필요하며, AltStore / SideStore의 동일 Wi-Fi 자동 갱신을 켜 두면 편리하게 유지할 수 있습니다.
   - 네이티브 `.ipa` 앱은 옆면 무음 스위치가 켜져 있어도 기준음·타격음이 하단 메인 스피커로 출력되며, `분석` 탭의 **유튜브 구간 내부 오디오 직접 캡처(`ReplayKit`)** 와 `프리셋` 탭의 **iOS 파일(Files) 앱 JSON 저장 시트**를 모두 사용할 수 있습니다.
   - **유튜브 캡처 시 참고**: `분석` 탭의 유튜브 구간 `ReplayKit` 오디오 캡처는 **드럼 튜너 앱 화면을 열어 둔 상태(포그라운드)** 에서 진행해야 합니다.

## 로컬 개발 · 테스트 · 모바일 앱 빌드

<details>
<summary><strong>개발 환경 요구 사항 · 웹/APK/IPA 빌드 및 PC CLI 사용법 펼쳐보기</strong></summary>

### 사전 요구 사항

- **Node.js 22.18 이상** (권장: 최신 LTS) 및 npm (`@capacitor/cli` 8 엔진 요구사항 및 PC 분석 CLI의 네이티브 TypeScript 실행에 필요)
- Android APK 빌드 시: JDK(`JAVA_HOME` 설정 필요) 및 Android SDK (`android/local.properties`에 `sdk.dir` 구성)
- iOS `.ipa` 로컬 빌드 시: macOS 및 Xcode (Windows/Linux 환경에서는 공개 저장소 무료 GitHub Actions `macos-15` 러너가 자동으로 `.ipa`를 빌드합니다)

### 웹 개발 및 테스트

```bash
# 의존성 설치
npm install

# 개발 서버 실행
npm run dev

# 단위 테스트 실행 (Vitest)
npm test

# TypeScript 타입 검사
npm run typecheck

# 프로덕션 빌드 (타입 검사 + Vite 번들)
npm run build
```

> 참고: 웹 빌드 결과물을 로컬에서 미리 보려면 `npm run preview`, Capacitor 프로젝트 동기화만 수행하려면 `npm run android:sync` 또는 `npm run ios:sync`를 사용할 수 있습니다. `main` 브랜치에 푸시하면 `.github/workflows/deploy-pages.yml`이 GitHub Pages(`https://ggumtakg.github.io/drum-tuner/`)로 PWA를 자동 배포합니다.

### PC 유튜브 / 오디오 드럼 분석 CLI

유튜브 링크 분석에는 `yt-dlp`와 `ffmpeg`, 로컬 `.mp3`/`.m4a` 등 압축 오디오 파일 분석에는 `ffmpeg`가 필요하며(예: `winget install yt-dlp.yt-dlp Gyan.FFmpeg`), 로컬 `.wav` 파일은 외부 도구 없이 바로 분석됩니다.

> ※ 개인 학습·드럼 조율 참고 목적 및 본인이 이용 권한을 가진 음원에 한해 사용해 주세요.

```powershell
# 유튜브 영상 특정 구간 분석 + 추출 WAV 저장
npm run analyze:yt -- "https://www.youtube.com/watch?v=..." --start 0 --duration 60 --save-wav drum.wav

# 로컬 WAV 파일 직접 분석
npm run analyze:yt -- "./drum.wav"
```

### Android APK 빌드 (Windows)

`JAVA_HOME`을 JDK 경로로 지정한 뒤 `npm run android:apk`를 실행하면 웹 빌드, Capacitor 동기화, Gradle Release APK(`assembleRelease`) 빌드를 순서대로 수행하고 프로젝트 루트에 `drum-tuner.apk`를 생성합니다. (`android/keystore.properties` 서명 설정이 있으면 정식 서명 APK가 생성되며, 서명 키가 없는 클론 환경에서는 `gradlew.bat assembleDebug`로 로컬 디버그 APK를 빌드할 수 있습니다.)

**PowerShell 예시:**

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-21"
npm run android:apk
```

### iOS 미서명 `.ipa` 빌드 (macOS 로컬 & 무료 GitHub Actions CI)

- **GitHub Actions 자동 빌드 (Mac 불필요 · 무료)**: 공개 저장소의 `.github/workflows/ios-build.yml` 워크플로가 `macos-15` 러너에서 `npm run typecheck` → `npm test` → `npm run build` → `npx cap sync ios` → iOS 시뮬레이터 컴파일 검증 및 실기기 Release 미서명 빌드(`CODE_SIGNING_ALLOWED=NO`)를 수행하여 `drum-tuner-ios-unsigned.ipa` 아티팩트를 생성하며, `v*` 태그 푸시 시 GitHub Release 자산으로 자동 첨부합니다.
- **macOS 로컬 빌드**:
  ```bash
  npm run ios:sync
  cd ios/App
  xcodebuild -project App.xcodeproj -scheme App -sdk iphoneos -destination "generic/platform=iOS" -configuration Release CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" DEVELOPMENT_TEAM="" -derivedDataPath ./DerivedDataDevice build
  ```
  빌드된 `DerivedDataDevice/Build/Products/Release-iphoneos/App.app`을 `Payload/App.app` 폴더 구조로 압축(`.zip` → `.ipa`)하면 `drum-tuner-ios-unsigned.ipa`를 만들 수 있습니다.

</details>

## 기술 스택

- **UI / 언어**: React 19, TypeScript 5
- **빌드 / PWA**: Vite 6, `vite-plugin-pwa`, GitHub Pages
- **오디오 / DSP**: Web Audio API, AudioWorklet (`pcm-worklet.js`, 미지원 환경 시 ScriptProcessor 폴백), TypeScript 기반 자체 DSP(Biquad 대역 통과 필터, 트랜지언트·피치 감지)
- **테스트**: Vitest
- **모바일 패키징**: Capacitor 8 Android & iOS (`com.personal.drumtuner`, 앱 이름: `드럼 튜너`)

## 라이선스

MIT License — 자세한 내용은 [LICENSE](./LICENSE) 파일을 참고하세요.
