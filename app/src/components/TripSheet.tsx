import React, { useEffect, useState } from "react";
import { Muted, Button, Chip, Field, Label, Row, Sheet } from "./ui";
import { friendlyError } from "./BoardBits";
import { closingDay } from "../lib/evening";
import { ymd } from "../lib/logic";
import { pickDate } from "../lib/pickTime";
import { spanLabel, tripProblem, type Trip } from "../lib/weekBook";
import { bookApi } from "../lib/weekBookApi";

/** Name a trip and its days. Everything written and photographed in them becomes its page. */
export function TripSheet({ open, trip, onClose, onSaved }: { open: boolean; trip?: Trip | null; onClose: () => void; onSaved: (t: Trip) => void }) {
  const today = closingDay(new Date());
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setTitle(trip?.title ?? ""); setFrom(trip?.from ?? today); setTo(trip?.to ?? today); setError(null);
  }, [open, trip?.id]);

  async function pick(which: "from" | "to") {
    const d = await pickDate(new Date(`${which === "from" ? from : to}T12:00:00`));
    if (!d) return;
    const day = ymd(d);
    if (which === "from") { setFrom(day); if (to < day) setTo(day); } else setTo(day);
  }
  async function save() {
    const t = { title: title.trim(), from, to };
    const problem = tripProblem(t);
    if (problem) { setError(problem); return; }
    setBusy(true);
    try { onSaved(trip ? await bookApi.editTrip(trip.id, t) : await bookApi.makeTrip(t)); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }

  return (
    <Sheet visible={open} onClose={onClose} title={trip ? "Change this trip" : "Make a trip page"}>
      <Field label="Where" value={title} onChangeText={setTitle} placeholder="Jaipur" maxLength={80} />
      <Label>First and last day</Label>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        <Chip icon="calendar-dots" label={spanLabel(from, from)} onPress={() => void pick("from")} />
        <Muted>to</Muted>
        <Chip icon="calendar-dots" label={spanLabel(to, to)} onPress={() => void pick("to")} />
      </Row>
      {error ? <Muted>{error}</Muted> : null}
      <Button title={trip ? "Save" : "Make the page"} busy={busy} onPress={() => void save()} />
    </Sheet>
  );
}
