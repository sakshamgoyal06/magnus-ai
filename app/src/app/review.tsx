import { Redirect } from "expo-router";
import React from "react";

/** Old links and notifications: the shutdown and the Sunday review are now part of Close the day. */
export default function Moved() {
  return <Redirect href="/catch-up" />;
}
