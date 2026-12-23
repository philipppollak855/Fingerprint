import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'de.abdruckatelier.mobil',
  appName: 'AbdruckMobil',
  webDir: 'dist-mobil',
  server: {
    androidScheme: 'https',
  },
};

export default config;
