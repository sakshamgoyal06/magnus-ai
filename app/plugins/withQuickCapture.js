// Expo config plugin: adds QuickCaptureActivity (capture from a home-screen widget without opening the
// app) and its FileProvider to the generated Android project. Source: plugins/quick-capture/.
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

const SCHEME = "lifeosquick";

function withManifest(config) {
  return withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    app.activity = (app.activity ?? []).filter((a) => a.$["android:name"] !== ".quick.QuickCaptureActivity");
    app.activity.push({
      $: {
        "android:name": ".quick.QuickCaptureActivity",
        // Opened by the widget library with an ACTION_VIEW intent. Not BROWSABLE, so web pages can't open it,
        // and it reads nothing but the mode and which widget to answer.
        "android:exported": "true",
        "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
        // Its own task: the sheet sits over the home screen and LifeOS itself doesn't come forward.
        "android:taskAffinity": "",
        "android:excludeFromRecents": "true",
        "android:launchMode": "singleTask",
        "android:windowSoftInputMode": "adjustResize",
      },
      "intent-filter": [{
        action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
        category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
        data: [{ $: { "android:scheme": SCHEME, "android:host": "capture" } }],
      }],
    });
    app.provider = (app.provider ?? []).filter((p) => p.$["android:name"] !== "androidx.core.content.FileProvider" || p.$["android:authorities"] !== "${applicationId}.quickcapture");
    app.provider.push({
      $: {
        "android:name": "androidx.core.content.FileProvider",
        "android:authorities": "${applicationId}.quickcapture",
        "android:exported": "false",
        "android:grantUriPermissions": "true",
      },
      "meta-data": [{ $: { "android:name": "android.support.FILE_PROVIDER_PATHS", "android:resource": "@xml/quick_capture_paths" } }],
    });
    return c;
  });
}

function withSources(config) {
  return withDangerousMod(config, ["android", (c) => {
    const pkg = config.android?.package;
    if (!pkg) throw new Error("withQuickCapture: android.package is required");
    const root = c.modRequest.platformProjectRoot;
    const src = path.join(c.modRequest.projectRoot, "plugins", "quick-capture");
    const javaDir = path.join(root, "app/src/main/java", ...pkg.split("."), "quick");
    fs.mkdirSync(javaDir, { recursive: true });
    const java = fs.readFileSync(path.join(src, "QuickCaptureActivity.java"), "utf8").replace("__PACKAGE__", pkg);
    fs.writeFileSync(path.join(javaDir, "QuickCaptureActivity.java"), java);
    const xmlDir = path.join(root, "app/src/main/res/xml");
    fs.mkdirSync(xmlDir, { recursive: true });
    fs.copyFileSync(path.join(src, "quick_capture_paths.xml"), path.join(xmlDir, "quick_capture_paths.xml"));
    return c;
  }]);
}

module.exports = function withQuickCapture(config) {
  return withSources(withManifest(config));
};
