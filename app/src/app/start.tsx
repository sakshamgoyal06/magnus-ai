import { Redirect, useLocalSearchParams } from "expo-router";
import React, { useEffect } from "react";
import { startItem } from "../lib/actions";
import { api } from "../lib/api";

/**
 * "Do it" on the home-screen One thing widget: the same as Do it in What now. Tell What now it was taken
 * (so it learns), mark the item started, and open the Pomodoro on it.
 */
export default function StartFromWidget() {
  const { itemId, logId } = useLocalSearchParams<{ itemId?: string; logId?: string }>();
  useEffect(() => {
    if (logId) void api.whatNowAct(logId, "do").catch(() => {});
    if (itemId) void startItem(itemId).catch(() => {});
  }, [itemId, logId]);
  return <Redirect href={itemId ? { pathname: "/focus", params: { itemId } } : "/what-now"} />;
}
