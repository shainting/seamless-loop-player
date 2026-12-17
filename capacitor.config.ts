import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.shain.seamlessloopplayer',
  appName: '無縫循環播放器',
  webDir: 'dist',
  android: {
    backgroundColor: '#070b14',
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
