/**
 * app.json plus the Google Maps Android key from the build environment (the repository is public, so the
 * key is never committed). The APK build passes GOOGLE_MAPS_ANDROID_KEY from a GitHub secret. Without it
 * the app still builds: maps show a note instead, and search, pins and routes keep working as lists.
 */
module.exports = ({ config }) => {
  const key = process.env.GOOGLE_MAPS_ANDROID_KEY || "";
  return {
    ...config,
    android: {
      ...config.android,
      ...(key ? { config: { ...(config.android && config.android.config), googleMaps: { apiKey: key } } } : {}),
    },
    extra: { ...config.extra, mapsReady: !!key },
  };
};
