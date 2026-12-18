import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.multifamilymethods.dealwise',
  appName: 'Dealwise',
  webDir: 'dist',
  backgroundColor: '#ffffff',
  ios: {
    // The page draws under the status bar and pads for it itself (safe-area insets).
    contentInset: 'never',
    backgroundColor: '#ffffff',
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: false, // hidden by the app once the first screen has rendered
      launchShowDuration: 3000,
      backgroundColor: '#ffffff',
      showSpinner: false,
    },
    LocalNotifications: {
      iconColor: '#007565',
    },
  },
};

export default config;
