// Entry. Headless pieces register first (they run with the app closed), then the router.
import { registerWidgetTaskHandler } from "react-native-android-widget";
import "./src/lib/background";
import "./src/lib/places";
import { widgetTaskHandler } from "./src/widgets/handler";

registerWidgetTaskHandler(widgetTaskHandler);

import "expo-router/entry";
