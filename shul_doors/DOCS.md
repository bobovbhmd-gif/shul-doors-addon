# Shul Manager

Runs the shul's Hartmann Protector.Net doors, the mikva magnet and the parking lot by zmanim,
Jewish holidays, events and situations, with the Shul Manager portal in the Home Assistant sidebar.

## Modes
- **practice** (start here): reads Protector.Net and writes down what it would do. Nothing at the doors changes.
  The banner and **See details** also show where the rules you entered differ from what the doors do today and tomorrow.
- **pilot**: only the doors listed in `pilot_doors` (for example `D301, D302`) are run by this add-on.
- **live**: every door in the portal is run by this add-on.
- **restore**: puts every door back on the schedule it had before, removes this add-on's schedules and overrides, then does nothing. Use it to switch the system off.

Practice mode never changes anything. Switching from live to practice leaves the doors on the last schedule the add-on loaded
(special days for about a month ahead). To hand the doors back, use **restore**.

Safety: if more than 3 doors drop off the list at once (for example by mistake), they are not put back automatically.
Use restore, or take doors off one or two at a time.

## How it runs the doors
- Each door gets its own weekly Door Time Zone named `SD <door>`, rewritten every night with the coming week's times.
  The door's previous Door Time Zone is remembered so it can be put back.
- Holidays, fasts, events, rabbi away and situations are loaded ahead as one-time overrides (up to `horizon_days` ahead,
  at most `budget` per door, whole days only). They are stored on the panels, so the doors keep following them even if this box is off.
- Overrides people make in Protector.Net are never touched, and they count toward the panel's limit of 32 per door.
- Opening or locking a door by hand, switching a situation, or setting the rabbi away reaches the doors within a few seconds; other changes within about 20 seconds.
- **Buzz open** (super admins) unlocks a door for a few seconds, like the release button. It doesn't change any schedule and is written to the history.
- **Open a door** on Home: tap it, pick a door, then Buzz open or open it for 5, 10, 20, 30 or 60 minutes.
- **Live entries** (admins) shows the last 100 entries and door changes, newest first. While it's open the box reads the doors every few seconds.
- **Shabbos magnet** (Settings): the magnet output is Off from candle lighting until a set time after Shabbos or yom tov ends, including two-day yom tov. Protector.Net has no one-time changes for outputs, so the box rewrites the output's weekly schedule every night for the coming 7 days. To let the box run it in pilot, add `MAG` to pilot_doors. Taking it off the list puts back the schedule it had before.
- **Speak instead of typing**: with an OpenAI key in `openai_api_key` (Configuration), speech goes to OpenAI's transcription (model in `stt_model`, about $0.006 a minute), which is told the shul's door names and words like Shabbos and Rabbeinu Tam so it spells them right. Without a key, the browser's own speech typing is used when it can, then Whisper on the box.
- **Screenshots in the assistant**: tap the paperclip, paste (Ctrl+V) or drop up to 4 pictures. They are made smaller before sending.
- **Text alerts (Twilio)**: `sms_mode` is `test` (nothing is sent, each text is listed under Settings, Alerts, Recent texts), `live` or `off`. For live, enter `twilio_account_sid`, an API key (`twilio_api_key_sid`, `twilio_api_key_secret`) and `twilio_messaging_service_sid`. Only contacts marked as having agreed get texts; anyone who replies STOP is never texted again. Alerts that work now: a door held open (from Home Assistant's door sensors), the box failing to update the doors, and rules that overlap.
- Every run reads everything back and compares it with the rules minute by minute.
- If the box is off: holidays stay exact for as long as they were loaded (about a month); ordinary days slowly drift by the zmanim
  (about a minute a day), because the weekly schedule is not being rewritten.

## Not connected yet
Guest codes and vendor access, badge access rules, alerts (texts and emails), door contact sensors, power and UPS status.
The portal says so where they appear.

## Settings
- `protector_url`: like `https://192.168.10.200:11001`
- `protector_username` / `protector_password`: a Protector.Net System Administrator. Type these here yourself.
- `partition`: leave empty to use the first partition.
- `sync_time`: nightly run, New York time.
- `mikva_url`: the mikva magnet controller (ControlByWeb X-600M), like `http://192.168.1.50`. If the controller has a sign in page (Secure Login), type its username and password into `mikva_username` and `mikva_password`: Shul Manager signs in the same way to read the custom schedules.
- `ahu_host`, `ahu_port` (502), `ahu_unit` (1): the mikva air handler (Siemens Climatix, Modbus TCP), like `192.168.1.60`. Mikva, Air handler shows the room (return air), the temperature the unit keeps it at, its humidity, supply air, the air after the coil, the outside air and its humidity, the fan, the status (Cooling or Off), the unit's clock and its own on and off times. Super admins also get **Check all readings**: every value the unit shares is read every 2 minutes and kept 30 days, with **Mark now** (change one thing on the unit's own screen, then **Read now** shows what moved), names you give each value, and **Download log** (a spreadsheet). Super admins can tap the line under the room temperature ("Keeps the room between 65° and 73°") to change the cooling and heating setpoints (60° to 85°, cooling at least 2° above heating); each change is written and read back. The only other thing ever written to the unit is its clock: **Set unit clock now** sets it to the real time and reads it back. A clock more than 5 minutes off is texted to the alert contacts (with problem texts on). Once the button worked, **Set it right by itself** lets Shul Manager fix the clock on its own (at most every 30 minutes) and text that it did.
- Air handler page (super admins): Mikva, Air handler, **Settings, compressors, changes and report**. Made for a phone:
  - **Now**: a copy of the unit's own main screen (return, exhaust, outside air, the room air damper, the coil section, the supply fan and supply, with the same readings in the same places; parts this unit doesn't have read 0.0 as on the unit; the fans turn while the unit runs), then everything the controller shares, grouped (air, fans and dampers, schedule and clock), plus **Every value** with a search. While the Now screen is open, the temperatures, humidity, fan and dampers update every 5 seconds (a green dot and "Live" at the bottom); the rest every 30 seconds. It stops when you leave the screen or switch apps.
  - **Compressors**: both circuits: suction and discharge pressure, temperatures, superheat, speed, condenser fan, expansion valve. Names follow the unit's points list; not yet checked on the unit's Circuit screen.
  - **Settings**: the temperatures up front. Fans, dampers, delays and heat or cool sit under a closed **Advanced** section, and each of those needs a tick ("I know what this changes") before Save. Every change is kept in its limits and in order (heating at least 2° below cooling, a damper or fan between its lowest and highest), written, read back, and kept in Changes. A setting says "Not yet checked" until you tap **I checked it on the unit's screen** after a change. Supply air when cooling and heating, room humidity, reheat, air after the coil and the two delays were proven on the unit's Set Points screen, and the room sensor setpoints and the supply limits (Htg Rst and Clg Rst, Min and Max) and backup heat on its Temp Set Points screen (Dec 12). Heating and Cooling mode setpoints and Heat or cool were proven on the Start Set Up screen; they only matter when the unit runs on supply air. The fans, dampers and free cooling were proven on the Fan and Damper Settings screen. The drying mode setpoint is locked on the unit's own screen, so Shul Manager doesn't offer it. If one part of the unit doesn't answer, All readings skips that part, says which, and reads the rest. The dew point setting isn't offered.
  - **On and off times** (top of Settings): the unit's own schedule, as on its Scheduler screen: each time turns the unit on or off on the days ticked. Super admins tap a time to change it, **Add a time** (up to 16), or **Remove this time**; nothing goes to the unit until **Save to the unit**, which writes only what changed, reads it all back and keeps it in Changes. Each time needs at least one day, and at least one time stays. The contractor sees the times but can't change them. A change made on the unit's own Scheduler screen shows in Changes as **At the unit**.
  - **Unit names** (bottom of Settings, super admins): tap a unit to give it a name, like the side of the building it's on. Shown at the top of the page and in texts. Kept only on the box.
  - **Turn on for…** (Now, under the room temperature): one drop-down, 30 minutes to 12 hours. It asks first, then adds an on and off time for today to the unit's own times (on the next minute of the unit's clock); when it ends the unit's times go back (the week plan's, when it runs the unit). While it runs, the same drop-down shows until when and who, and has **Stop: back to the schedule**. Kept in Changes. Super admins and contractors who may change settings.
  - **By text**: super admins and people with **See the mikva temperature** can text the shul's door number for the air handler's status (on or off, room, humidity, set temperatures, outside, next on or off). Super admins and people with **Turn on the mikva air handler by text** (Users, their card) can also turn it on for a while or back to its schedule; the assistant says what will happen and waits for OK.
  - **Week plan** (top of Settings): the unit's clock knows only weekdays, so Shul Manager plans the coming 7 days by the Jewish calendar and candle lighting and writes them into the unit's on and off times. **Special days**: each has its kinds of day (Shabbos, Friday, Yom Tov, Erev Yom Tov, Erev Yom Kippur, Yom Kippur, Rosh Hashana, Tisha B'Av, Chanuka from erev Chanuka to day 7, and more), the weekdays it may fall on, and its times; a time is a clock time or minutes before or after candle lighting, sunset, tzeis or havdalah. **Mikva closed** keeps the unit off all day. The first special day in the list that fits a date sets its times (move them up or down); dates none of them fit run the **Regular week** (**Copy the unit's times now** starts it from the unit). **Start with the usual special days** adds Mikva closed, Rosh Hashana on a weekday, Shabbos and Yom Tov, Erev Yom Kippur, Friday and Erev Yom Tov, and Chanuka, with no times: you set every time. A Tisha B'Av pushed to Sunday follows the calendar. **How it runs**: Off (not used), Show only (shows the coming 7 days, nothing goes to the unit), Runs the unit (asks first, then writes the coming week right away and every night after 12:20 AM; only what differs is written, read back, and kept in Changes as "Week plan"; a failure is texted to the alert contacts and tried again in an hour). The unit holds 16 times, so a week can use at most 16 different times. **Time to reach the set temperature**: every start, the minutes from turning on until the room (return air) reaches the room set temperature, kept for the last 400 starts, to help set the on times.
  - **Changes**: who changed what, from and to, kept a year. A setting that changes on the unit itself (its own screen) shows as **At the unit** and is texted to the alert contacts (with problem texts on).
  - **Report**: pick the days (up to 31): each day's on and off times, hours running, cooling, heating and drying, compressor hours, room, humidity and outside ranges, unit clock problems, the changes, and the readings every 15 minutes. **Print or save as PDF**, or **Download as a spreadsheet** (it also lists every setting's value now, under **Settings now**, so one download shows where everything stands).
- `ahu_model`, `ahu_serial`: optional, shown on the report's heading.
- HVAC contractor: Settings, Users, Add a person, **Mikva HVAC contractor (own web address)**, with their email. They get no Home Assistant login and can't open Shul Manager. They sign in on their own web address with a code sent to their email and see only the mikva HVAC page (the same page as above). Their card has **Change the air handler's settings** (on by default). Every change is kept with their name. To set up the address once:
  1. Cloudflare Zero Trust, Networks, Tunnels, your tunnel, Public Hostname, Add: a new subdomain (for example `hvac`), Service `HTTP`, URL: the Shul Manager add-on's hostname (shown on the add-on's Info page) with port `8100`, the same as the texting address.
  2. Zero Trust, Access, Rule groups, Add: name it `Shul Manager contractors` (or set `cloudflare_contractor_group`). Shul Manager keeps it filled with the contractors' emails and the super admins'. Contractors are kept out of the building's own sign-in list.
  3. Zero Trust, Access, Applications, Add, Self-hosted: the new address, sign in with One-time PIN, a policy that includes the rule group above. Copy the application's **Audience (AUD) tag**.
  4. Add-on Configuration: `contractor_access_team` (your team name, as in `yourteam.cloudflareaccess.com`) and `contractor_access_aud` (the tag). Restart the add-on.
  The box checks Cloudflare's sign-in itself on every request; that address reaches only the mikva HVAC page.
- `atrium_url`: the parking lot controller (CDVI Atrium), like `http://192.168.1.60:8081`, with `atrium_username` / `atrium_password` of a user made for Shul Manager. Type these here yourself.
- Changes to the mikva magnet and opening the parking lot stay off until a super admin turns them on under Settings, Controllers.
- Parking lot schedule: parking times are ordinary rules on the two entrances (they show under Parking lot in the rule editor), so events, Yom Tov, the Rav away, the summer and winter clock, situations and special dates are shared with the doors. Each entrance can be Normal (key tags), Open or Locked. The parking page lists the shul's events and special dates with what the parking does for each. Locked isn't connected to the controller yet; until it is, a Locked entrance is left as it was.
- Mikva thermostats set by hand (here or in the Meross app) go back to their schedule at the next scheduled change, unless someone taps Keep it.
- Mikva temperature by text only: in Settings, Users, Add a person, pick "Mikva temperature by text only" and enter their mobile. When you save, they get a welcome text with short instructions (their card has "Send welcome text again"). Any text they send to the shul's number, even a voice note, gets the same answer: each pool's temperature and whether it's ready. The AI isn't used for them. No sign-in is made: they can't open Shul Manager, and can't open doors or change anything by text. This works even when opening doors by text is off. Anyone with "See the mikva temperature" can also ask by text, and gets the set points too.
- Per-user switches: "Open the parking lot" lets a restricted user buzz the parking lot open or keep it open for a set time (up to 4 hours) from Open a door. "See the mikva temperature" shows the temperature page without changing anything.
- Mikva special day schedules: a set of days (for example Erev Chanukah and days 1 to 7, or both days of Rosh Hashana) can have its own times for each pool, optionally only when the day falls on Sunday to Thursday. It wins over the "runs like" choice for that day.
- Mikva heat-ups: from the temperature log, how long each pool takes for the preheat and for the heat to the temperature people use, with a suggested start time. The "isn't warming up" alert compares the rise with each pool's usual speed.
- Sign-in accounts: Shul Manager makes and resets Home Assistant logins for the people you add. It never changes a Home Assistant administrator, and passwords are never stored.

## HVAC (Pelican)
- Dashboard: your areas, each with an on/off switch. Tap an area to see its thermostats; each has its own switch and a minus/plus for the set point. Turning an area off asks for a second tap.
- Tap a thermostat for its dial: what it's set to, the room temperature, outside, humidity, and Mode, Fan, Hold, Keypad, Schedule and History.
- A hold is any change by hand. It lasts until the next scheduled change, for a set time, until a time you pick, or with no end. It can start now or later (up to 14 days ahead), and can lock the thermostat's keypad while it's held (unlocked again when it ends).
- Running holds are listed at the top with +30 min, +1 hr and End hold. Holds set for later show when they start, with Cancel.
- Keypad (in the thermostat's window) locks the keypad on the wall with no hold: the schedule keeps running and the keypad stays locked through every change until someone unlocks it there. A hold shows the pause sign; a locked keypad shows the lock.
- History shows how long heating and cooling ran.

## Door activity
Reports read the card swipes from the Protector.Net integration's "Last Door Log" sensors in Home Assistant (read only) and keep them for about a year.

## Your data
Rules and settings are in the add-on's data folder, with a copy every day for 60 days (`backups`).
If the rules file is ever damaged, the newest good copy is loaded and the damaged one is kept. If there is no good copy,
the add-on pauses and changes nothing; the doors keep running on what is already in the panels.
