# Chai pe Charcha ☕

A one-screen phone app for a daily chai meetup. It shows who's coming, what time you're meeting, and whose turn it is to buy.

Live: https://suryarao.in/chaipe-charcha/

Same pattern as `roadtrip-liveroad`: a static web app (HTML/CSS/JS) with a Google Sheet as the backend, through a Google Apps Script web app.

## What it does

- **One simple screen.** The top shows the date, the meeting time and whose turn it is. Below are all the names. Anyone can tap anyone's name: once = coming (green ✓), twice = bought chai (green ✓✓), three times = not coming (red ✓), four times = back to not marked (grey ✓). Everything else is under **More**.
- **Auto check-in.** Turn on the switch and the app checks you in when you're within 150 m of the restaurant, between 3 PM and 10 PM, while the app is open. To check in with the app closed, use the personal check-in link in Settings with an iPhone Shortcuts *Arrive* automation, or MacroDroid/Tasker on Android.
- **Meeting time.** The default is 6:00 PM. Anyone can propose another time, and others pick it ("Me too") or propose their own. The time with the most people behind it wins; on a tie, the most recent vote wins. People who said they can't come don't count.
- **Whose turn (chai-based).** Each person has a count: how many days they've had chai that someone else paid for since they last paid. Of the people coming or here, the one with the highest count pays, and paying resets their count to 0. So people who come often pay often, and people who come now and then pay now and then. Ties go to whoever paid longest ago, then the Members order. If nobody has answered yet, it shows the regular with the highest count who hasn't said "not coming". Tap **ⓘ Why is it …'s turn?** under the turn line to see everyone's count. Anyone can pay out of turn (tap their name twice). The app records who paid, whose turn it was, and who's next. The counts come from the Present column of the Days tab.
- **Done for today.** The button at the end closes the day for everyone and moves the app to tomorrow, so people can already say if they're coming. At 7:30 PM (`Day Ends` in Settings) the app moves on by itself. If people came but nobody recorded who paid, the next day shows a card asking who bought.
- **Update past days.** Under Past days, anyone can fix the last 10 days. Tap a name once = came, twice = bought chai, three times = didn't come, then Save. The rotation recomputes from these.
- **Skipped days.** After 7 PM, if nobody has responded, a trigger marks the day as skipped. Nobody's count changes. A later check-in brings the day back.
- **Notifications.** Every update goes to an [ntfy](https://ntfy.sh) topic: check-ins, time proposals, who paid, and skipped days. Install the free ntfy app and subscribe to get push notifications even when the app is closed. While the app is open, it also shows in-app and browser notifications.

## Set up (once)

1. Create a new Google Sheet, for example "Chai pe Charcha".
2. Go to Extensions > Apps Script, delete the default code, paste in `apps-script.js`, and save.
3. Pick **setup** in the function menu and click **Run**. Allow the permissions. This creates the tabs (Members, Settings, Events, Days), a private push topic, and the 7 PM check, which runs every 30 minutes.
4. In the **Members** tab, add one row per person: Name, Order (breaks ties in the turn order), Regular (`yes`, or `no` for people who join sometimes), Active (`yes`).
5. Go to Deploy > New deployment > Web app. Set Execute as to **Me** and Who has access to **Anyone**, then copy the `/exec` URL.
6. Open the app, paste the URL, and pick your name.
7. In **Settings > Invite the group**, copy the link and send it to the group. It connects their phones to the same sheet.
8. Optional: set a passphrase in Project Settings > Script properties > `ACCESS_KEY`. Invite links include the passphrase.

After changing `apps-script.js`, go to Deploy > Manage deployments > Edit > New version.

## The sheet

| Tab | What's in it |
|---|---|
| Members | Name, Order (breaks ties in the turn order), Regular (`no` for people who join sometimes), Active (`no` hides someone) |
| Settings | Place, Lat/Lng, Radius Meters, Default Time, Skip After, Auto From/Until, Time Zone, Push Topic |
| Events | One row per tap: coming, cant, here, propose, accept, undo |
| Days | One row per finished day: who bought (`met`) or `skipped` |

You can fix anything by editing the sheet by hand. The app recomputes the rotation from the Days tab every time.

The restaurant is set to 8562 W 133rd St, Overland Park. If the pin is off, tap **I'm at the restaurant: use my location** in Settings.
