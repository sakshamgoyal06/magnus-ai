# Photos on moments

A photo sent with "note this" or "add a moment" used to be read by Magnus and then thrown away: only the words were saved, and the phone deletes its copy once a message is sent.

- **From Chat** (typed, dictated or photo only): when the message saves a moment, its photos (up to 4) are stored and attached to the first moment it made. If that moment was already there, the photos join it, and Undo takes only those back. Photos sent for anything else (a receipt, a poster) are still only read, not kept.
- **On the moment's page**: a Photos card to add from the camera or gallery and to remove. Up to 10 per moment. Removing deletes the file.
- **From the Journal**: Camera and Gallery beside "Tell about your day" and "Add a moment". They wait on the phone until they can be sent; a server without the migration only makes them wait, not get lost.
- Thumbnails show in the Journal, on the Moments screen and on the card in Chat; tap for full screen.
- If storage fails, the moment is saved anyway and Magnus says the photo isn't with it.

Files sit in the private `board` bucket under `<user>/items/`, paths on `items.photos`. The app gets 6-hour signed links in `photo_links`, which are never stored, and caches pictures by path. Deleting an account deletes the files.

Needs `supabase/migrations/20261225000000_item_photos.sql`. Until it has been run, moments save as before with the "couldn't keep the photo" note.
