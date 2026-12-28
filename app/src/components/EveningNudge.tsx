import React, { useState } from "react";
import { eveningNudge, setEveningNudge } from "../lib/day";
import { clockLabel, type EveningNudge } from "../lib/evening";
import { hhmm, pickTime } from "../lib/pickTime";
import { Button, Panel, Toggle } from "./ui";

/** When the evening nudge rings. The switch turns it off. */
export function EveningNudgeCard() {
  const [n, setN] = useState(eveningNudge);
  const save = (next: EveningNudge) => { setN(next); void setEveningNudge(next); };
  async function change() {
    const [h, m] = n.time.split(":").map(Number);
    const at = await pickTime(new Date(2026, 0, 1, h, m));
    if (at) save({ on: true, time: hhmm(at) });
  }
  return (
    <Panel icon="moon-stars" title="Evening nudge" line={n.on ? `Every evening at ${clockLabel(n.time)}, to journal and close the day.` : "Off. It asks you to journal and close the day."}
      right={<Toggle label="Evening nudge" value={n.on} onValueChange={(on) => save({ ...n, on })} />}>
      <Button small kind="secondary" title="Change the time" onPress={() => void change()} />
    </Panel>
  );
}
