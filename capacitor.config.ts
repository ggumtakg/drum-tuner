import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.personal.drumtuner',
  appName: '드럼 튜너',
  webDir: 'dist',
  backgroundColor: '#080d18',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SystemBars: {
      style: 'DARK',
    },
  },
};

export default config;
