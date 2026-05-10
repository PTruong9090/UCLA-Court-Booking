# UCLA Court Booking

CLI automation for booking UCLA SCRC tennis court reservations through the UCLA Recreation booking site.

The script opens a visible Chromium browser, uses your saved UCLA Recreation session when available, helps with UCLA SSO/Duo login when needed, selects an eligible SCRC court, and clicks the matching `Book Now` button.

## Requirements

- Node.js 18 or newer
- npm
- A valid UCLA Recreation account
- Duo access for UCLA login

## Setup

Install dependencies:

```powershell
npm install
```

If Chromium is not installed for Playwright yet, install it:

```powershell
npx playwright install chromium
```

Create your local `.env` file from the example:

```powershell
Copy-Item .env.example .env
```

Then edit `.env`:

```env
UCLA_USERNAME=your_ucla_logon
UCLA_PASSWORD=your_ucla_password
```

The `.env` file is only used locally. Duo approval still happens on your trusted device.

## Commands

Log in and save a reusable browser session:

```powershell
npm run login
```

Book interactively:

```powershell
npm run book
```

Book a specific date and time:

```powershell
node book.js book --date 2026-05-12 --time 15:00
```

Check availability without booking:

```powershell
node book.js book --date 2026-05-12 --time 15:00 --dry-run
```

Run tests:

```powershell
npm test
```

## Booking Behavior

Dates use `YYYY-MM-DD`. Times use 24-hour `HH:MM`, and reservations must start on the hour.

The script currently works with the four visible booking days shown by UCLA Recreation: today plus the next three days.

Eligible courts are configured as:

- Weekend: courts 2, 3, 4, 5, and 6 from 10:00 through 19:00
- Weekday courts 2, 3, and 4: 08:00 through 19:00
- Weekday court 5: 13:00 through 15:00
- Weekday court 6: 08:00 through 15:00

For the last visible booking day, the script waits before opening Chromium if the requested time has not released yet. It opens the session about 5 minutes before release, starts polling shortly before the target time, and checks eligible courts until it finds a matching `Book Now` button or times out.

## Saved Files

- `auth/storageState.json`: saved Playwright login session
- `artifacts/`: diagnostic screenshots when booking or login fails
- `.env`: local UCLA username/password values

If login starts failing unexpectedly, remove `auth/storageState.json` and run:

```powershell
npm run login
```

## Troubleshooting

If the script cannot find a date, court, or booking button, check the latest screenshot in `artifacts/`. UCLA Recreation changes its page markup occasionally, and those screenshots usually show whether the page is logged out, still loading, or using a changed selector.

If Duo approval takes too long, rerun `npm run login` and approve the push before starting a booking attempt.

## Disclaimer

This project is personal automation for UCLA Recreation bookings. Use it responsibly and follow UCLA Recreation reservation policies.
