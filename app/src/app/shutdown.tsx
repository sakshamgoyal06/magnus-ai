import { Redirect } from "expo-router";
import React from "react";

/** Old links and notifications: the shutdown is now Close the day. */
export default function Moved() {
  return <Redirect href="/close-day" />;
}
