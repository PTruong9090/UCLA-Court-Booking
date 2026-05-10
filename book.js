import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIME_ZONE = "America/Los_Angeles";
const BOOKING_URL = "https://secure.recreation.ucla.edu/booking";
const HOME_URL = "https://secure.recreation.ucla.edu/";
const ENV_PATH = path.join(__dirname, ".env");
const STORAGE_STATE = path.join(__dirname, "auth", "storageState.json");
const ARTIFACT_DIR = path.join(__dirname, "artifacts");
const COURTS = [2, 3, 4, 5, 6];
const POLL_INTERVAL_MS = 700;
const POLL_TIMEOUT_MS = 90_000;
const LOGIN_WAIT_MS = 10 * 60_000;
const OPEN_SOON_LEAD_MS = 5 * 60_000;
const POLL_LEAD_MS = 5_000;
const BOOKING_WINDOW_DAYS = 4;

function logStep(message) {
  const stamp = new Date().toLocaleTimeString();
  console.log(`[${stamp}] ${message}`);
}

export function parseCliDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) {
    throw new Error("Date must use YYYY-MM-DD format.");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Invalid date: ${value}`);
  }

  return { year, month, day };
}

export function parseCliTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value ?? "");
  if (!match) {
    throw new Error("Time must use 24-hour HH:MM format.");
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new Error(`Invalid time: ${value}`);
  }

  return hours * 60 + minutes;
}

export function timeToMinutes(value) {
  return parseCliTime(value);
}

export function isSlotStart(minutes) {
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 23 * 60 && minutes % 60 === 0;
}

export function eligibleCourtsForSlot(dateValue, timeValue) {
  const date = parseCliDate(dateValue);
  const minutes = parseCliTime(timeValue);
  const dayOfWeek = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const hour = minutes / 60;

  if (!isSlotStart(minutes)) {
    return [];
  }

  if (isWeekend) {
    return hour >= 10 && hour <= 19 ? [...COURTS] : [];
  }

  const eligible = [];
  if (hour >= 8 && hour <= 19) eligible.push(2, 3, 4);
  if (hour >= 13 && hour <= 15) eligible.push(5);
  if (hour >= 8 && hour <= 15) eligible.push(6);
  return eligible;
}

export function buildTimeLabel(timeValue) {
  const start = parseCliTime(timeValue);
  const startClock = clockParts(start);
  const endClock = clockParts(start + 50);
  const startLabel =
    startClock.suffix === endClock.suffix
      ? `${startClock.hour}:${startClock.minute}`
      : `${startClock.hour}:${startClock.minute} ${startClock.suffix}`;
  return `${startLabel} - ${endClock.hour}:${endClock.minute} ${endClock.suffix}`;
}

export function releaseDateForLastVisibleDay(targetDateValue, timeValue, currentParts = getZonedParts()) {
  parseCliDate(targetDateValue);
  const minutes = parseCliTime(timeValue);
  return zonedTimeToUtc({
    year: currentParts.year,
    month: currentParts.month,
    day: currentParts.day,
    hour: Math.floor(minutes / 60),
    minute: minutes % 60,
  });
}

export function releasePlanForSelection(dateValue, timeValue, currentParts = getZonedParts(), now = new Date()) {
  const bookingWindow = buildBookingWindow(currentParts);
  const lastWindowDate = bookingWindow[bookingWindow.length - 1];
  const isLastWindowDay = dateValue === lastWindowDate;
  const releaseDate = releaseDateForLastVisibleDay(dateValue, timeValue, currentParts);
  return {
    isLastWindowDay,
    releaseDate,
    shouldWaitForRelease: isLastWindowDay && now.getTime() < releaseDate.getTime(),
  };
}

export function buildBookingWindow(currentParts = getZonedParts()) {
  return Array.from({ length: BOOKING_WINDOW_DAYS }, (_, offset) =>
    dateKey(addDays(currentParts, offset)),
  );
}

export function validTimeOptionsForDate(dateValue) {
  const options = [];
  for (let hour = 0; hour <= 23; hour += 1) {
    const timeValue = `${String(hour).padStart(2, "0")}:00`;
    if (eligibleCourtsForSlot(dateValue, timeValue).length > 0) {
      options.push(timeValue);
    }
  }
  return options;
}

function formatClock(totalMinutes) {
  const parts = clockParts(totalMinutes);
  return `${parts.hour}:${parts.minute} ${parts.suffix}`;
}

function clockParts(totalMinutes) {
  const minutesInDay = ((totalMinutes % 1440) + 1440) % 1440;
  const hour24 = Math.floor(minutesInDay / 60);
  const minute = minutesInDay % 60;
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 || 12;
  return { hour: hour12, minute: String(minute).padStart(2, "0"), suffix };
}

function getZonedParts(date = new Date(), timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(byType.year),
    month: Number(byType.month),
    day: Number(byType.day),
    hour: Number(byType.hour),
    minute: Number(byType.minute),
    second: Number(byType.second),
  };
}

function zonedTimeToUtc(parts, timeZone = TIME_ZONE) {
  let guess = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute));

  for (let index = 0; index < 4; index += 1) {
    const actual = getZonedParts(guess, timeZone);
    const wantedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const actualUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
    );
    const deltaMinutes = (wantedUtc - actualUtc) / 60_000;
    if (deltaMinutes === 0) break;
    guess = new Date(guess.getTime() + deltaMinutes * 60_000);
  }

  return guess;
}

function compareDateParts(left, right) {
  return (
    Date.UTC(left.year, left.month - 1, left.day) -
    Date.UTC(right.year, right.month - 1, right.day)
  );
}

function addDays(parts, days) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function dateKey(parts) {
  return [
    String(parts.year).padStart(4, "0"),
    String(parts.month).padStart(2, "0"),
    String(parts.day).padStart(2, "0"),
  ].join("-");
}

function parseArgs(argv) {
  const [command, ...tokens] = argv;
  const options = { _: [] };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith("--")) {
      options._.push(token);
      continue;
    }

    const [rawKey, inlineValue] = token.slice(2).split("=", 2);
    if (["dry-run", "help"].includes(rawKey)) {
      options[rawKey] = true;
      continue;
    }

    const next = inlineValue ?? tokens[index + 1];
    if (!next || next.startsWith("--")) {
      throw new Error(`Missing value for --${rawKey}.`);
    }
    options[rawKey] = next;
    if (inlineValue === undefined) index += 1;
  }

  return { command, options };
}

function usage() {
  return [
    "Usage:",
    "  node book.js login",
    "  node book.js book",
    "  node book.js book --date YYYY-MM-DD --time HH:MM [--dry-run]",
    "",
    "`book` uses your saved session when available. If needed, it logs in with .env, requests Duo push, waits for approval, then books.",
    "",
    "Examples:",
    "  node book.js login",
    "  node book.js book",
    "  node book.js book --date 2026-05-12 --time 15:00",
    "  node book.js book --date 2026-05-12 --time 15:00 --dry-run",
    "",
    "Optional .env:",
    "  UCLA_USERNAME=your_ucla_logon",
    "  UCLA_PASSWORD=your_ucla_password",
  ].join("\n");
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function waitForVisible(locator, timeout) {
  await locator.waitFor({ state: "visible", timeout });
  return true;
}

async function firstVisibleLocator(locator, timeout = 750) {
  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (await waitForVisible(candidate, timeout).catch(() => false)) {
      return candidate;
    }
  }

  return null;
}

async function launchBrowser() {
  const { chromium } = await import("playwright");
  return chromium.launch({ headless: false });
}

async function runLogin() {
  await loadDotEnv();
  await fs.mkdir(path.dirname(STORAGE_STATE), { recursive: true });
  const browser = await launchBrowser();
  const context = await browser.newContext();
  const page = await context.newPage();

  logStep("Opening UCLA booking login. I will fill UCLA SSO from .env when available.");
  logStep("Duo approval still has to happen on your trusted device.");
  await page.goto(BOOKING_URL, { waitUntil: "domcontentloaded" });
  await openTennisBooking(page);
  await completeLoginAndOpenBooking(page, context);
  await browser.close();
}

async function completeLoginAndOpenBooking(page, context) {
  await fs.mkdir(path.dirname(STORAGE_STATE), { recursive: true });

  const deadline = Date.now() + LOGIN_WAIT_MS;
  const loginState = { uclaLogonClicked: false, credentialsSubmitted: false, duoPushRequested: false };
  while (Date.now() < deadline) {
    if (page.isClosed()) {
      throw new Error("Browser page was closed before login/booking page setup finished.");
    }

    logStep(`Login loop on ${page.url()}`);
    await assistUclaLogin(page, loginState);

    if (page.url().replace(/\/$/, "") === HOME_URL.replace(/\/$/, "")) {
      logStep("Reached UCLA Rec home after login; navigating back to booking page.");
      await page.goto(BOOKING_URL, { waitUntil: "domcontentloaded" });
      await openTennisBooking(page);
    }

    if (await isOnBookingPage(page)) {
      await context.storageState({ path: STORAGE_STATE });
      logStep(`Saved login session to ${path.relative(__dirname, STORAGE_STATE)}.`);
      return;
    }
    await page.waitForTimeout(1_000);
  }

  await saveDiagnostic(page, "login-timeout");
  throw new Error("Login timed out before the booking page loaded.");
}

async function loadDotEnv() {
  if (!(await pathExists(ENV_PATH))) {
    return;
  }

  const content = await fs.readFile(ENV_PATH, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const equalsIndex = line.indexOf("=");
    if (equalsIndex === -1) continue;

    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();
    if (!key || process.env[key] !== undefined) continue;

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

async function assistUclaLogin(page, state) {
  if (!state.uclaLogonClicked) {
    const clicked = await clickUclaLogon(page);
    if (clicked) {
      state.uclaLogonClicked = true;
      logStep("Clicked UCLA Logon.");
      await page.waitForLoadState("domcontentloaded").catch(() => {});
    }
  }

  if (!state.credentialsSubmitted) {
    const submitted = await fillAndSubmitCredentials(page);
    if (submitted) {
      state.credentialsSubmitted = true;
      logStep("Submitted UCLA username/password from .env.");
      await page.waitForLoadState("domcontentloaded").catch(() => {});
    }
  }

  if (!state.duoPushRequested) {
    const requested = await requestDuoPush(page);
    if (requested) {
      state.duoPushRequested = true;
      logStep("Requested Duo push. Approve it on your device to continue.");
    }
  }
}

async function clickUclaLogon(page) {
  const candidates = [
    page.getByRole("button", { name: /click here for ucla logon/i }).first(),
    page.getByRole("link", { name: /click here for ucla logon/i }).first(),
    page.locator('a:has-text("CLICK HERE FOR UCLA LOGON")').first(),
    page.locator('button:has-text("CLICK HERE FOR UCLA LOGON")').first(),
    page.locator('input[value*="UCLA LOGON" i]').first(),
    page.getByText(/click here for ucla logon/i).first(),
  ];

  for (const candidate of candidates) {
    if (await waitForVisible(candidate, 1_000).catch(() => false)) {
      await candidate.click();
      return true;
    }
  }

  return false;
}

async function fillAndSubmitCredentials(page) {
  const username = process.env.UCLA_USERNAME;
  const password = process.env.UCLA_PASSWORD;

  if (!username || !password) {
    return false;
  }

  const usernameField = page
    .locator(
      [
        'input[name="j_username"]',
        'input[name="username"]',
        'input[name="login"]',
        'input[type="email"]',
        'input[type="text"]',
      ].join(", "),
    )
    .first();
  const passwordField = page
    .locator('input[name="j_password"], input[name="password"], input[type="password"]')
    .first();

  const hasUsername = await waitForVisible(usernameField, 500).catch(() => false);
  const hasPassword = await waitForVisible(passwordField, 500).catch(() => false);
  if (!hasUsername || !hasPassword) {
    return false;
  }

  await usernameField.fill(username);
  await passwordField.fill(password);

  const submit = page
    .getByRole("button", { name: /sign in|log in|login|continue|next/i })
    .first();
  if (await waitForVisible(submit, 1_000).catch(() => false)) {
    await submit.click();
  } else {
    await passwordField.press("Enter");
  }

  return true;
}

async function requestDuoPush(page) {
  const frames = [page, ...page.frames()];

  for (const frame of frames) {
    const pushButton = frame
      .getByRole("button", {
        name: /send.*push|duo push|push notification|send me a push|send push/i,
      })
      .first();

    if (await waitForVisible(pushButton, 500).catch(() => false)) {
      await pushButton.click();
      return true;
    }
  }

  return false;
}

async function runBook(options) {
  logStep("Resolving booking selection.");
  const selection = await resolveBookingSelection(options);
  const dateValue = selection.date;
  const timeValue = selection.time;
  logStep(`Selected ${dateValue} at ${timeValue}.`);

  if (!dateValue || !timeValue) {
    throw new Error("Booking requires --date YYYY-MM-DD and --time HH:MM.");
  }

  parseCliDate(dateValue);
  const minutes = parseCliTime(timeValue);
  if (!isSlotStart(minutes)) {
    throw new Error("UCLA tennis reservations start on the hour, for example 08:00 or 15:00.");
  }

  const eligibleCourts = eligibleCourtsForSlot(dateValue, timeValue);
  if (eligibleCourts.length === 0) {
    throw new Error(`No SCRC courts are eligible for ${dateValue} ${timeValue} under the configured rules.`);
  }

  await loadDotEnv();
  const dryRun = Boolean(options["dry-run"]);
  logStep(`Dry run: ${dryRun ? "yes" : "no"}.`);

  const preOpenReleasePlan = releasePlanForSelection(dateValue, timeValue);
  if (preOpenReleasePlan.shouldWaitForRelease) {
    logStep(
      `${dateValue} ${buildTimeLabel(timeValue)} is on the last booking day and should release at ${preOpenReleasePlan.releaseDate.toLocaleString()}.`,
    );
    await waitUntilLoginWindow(preOpenReleasePlan.releaseDate);
  }

  const browser = await launchBrowser();
  const contextOptions = (await hasUsableStorageState()) ? { storageState: STORAGE_STATE } : {};
  logStep(
    Object.keys(contextOptions).length > 0
      ? "Creating browser context with saved session."
      : "Creating browser context without saved session; login will run if needed.",
  );
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  try {
    logStep("Preparing booking page.");
    await prepareBookingPage(page, context);
    logStep("Reading visible booking dates from page.");
    const visibleDates = await getVisibleBookingDates(page);
    logStep(`Visible dates: ${visibleDates.map(dateKey).join(", ")}.`);
    validateDateInWindow(dateValue, visibleDates);
    const lastVisibleDate = visibleDates[visibleDates.length - 1];
    const isLastVisibleDay = dateValue === dateKey(lastVisibleDate);
    const releaseDate = releaseDateForLastVisibleDay(dateValue, timeValue);
    const shouldWaitForRelease = isLastVisibleDay && Date.now() < releaseDate.getTime();
    logStep(
      `Last visible day: ${isLastVisibleDay ? "yes" : "no"}; release wait needed: ${
        shouldWaitForRelease ? "yes" : "no"
      }.`,
    );

    if (shouldWaitForRelease) {
      logStep(`${dateValue} ${buildTimeLabel(timeValue)} is not available yet; waiting for release polling.`);
      const pollingPages = await setupPollingPages(context, {
        dateValue,
        eligibleCourts,
      });
      await waitUntilReleaseWindow(releaseDate);
      const result = await pollCourtsUntilBooked(context, {
        dateValue,
        timeValue,
        eligibleCourts,
        dryRun,
        pages: pollingPages,
      });
      await browser.close();
      return result;
    }

    const immediateResult = await tryCourtsOnPage(page, {
      dateValue,
      timeValue,
      eligibleCourts,
      dryRun,
    });

    await browser.close();
    return immediateResult;
  } catch (error) {
    await saveDiagnostic(page, "booking-error");
    await browser.close();
    throw error;
  }
}

async function resolveBookingSelection(options) {
  const selection = {
    date: options.date,
    time: options.time,
  };

  if (selection.date && selection.time) {
    return selection;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    if (!selection.date) {
      selection.date = await promptChoice(
        rl,
        "Select booking date:",
        buildBookingWindow().map((dateValue) => ({
          value: dateValue,
          label: formatDateChoice(dateValue),
        })),
      );
    }

    parseCliDate(selection.date);

    if (!selection.time) {
      selection.time = await promptChoice(
        rl,
        "Select booking time:",
        validTimeOptionsForDate(selection.date).map((timeValue) => ({
          value: timeValue,
          label: `${formatClock(parseCliTime(timeValue))} (${buildTimeLabel(timeValue)})`,
        })),
      );
    }
  } finally {
    rl.close();
  }

  return selection;
}

async function promptChoice(rl, title, choices) {
  if (choices.length === 0) {
    throw new Error(`No choices available for: ${title}`);
  }

  console.log("");
  console.log(title);
  choices.forEach((choice, index) => {
    console.log(`  ${index + 1}. ${choice.label}`);
  });

  while (true) {
    const answer = (await rl.question(`Enter 1-${choices.length}: `)).trim();
    const selectedIndex = Number(answer) - 1;
    if (Number.isInteger(selectedIndex) && choices[selectedIndex]) {
      return choices[selectedIndex].value;
    }

    console.log(`Please enter a number from 1 to ${choices.length}.`);
  }
}

function formatDateChoice(dateValue) {
  const parts = parseCliDate(dateValue);
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

async function hasUsableStorageState() {
  if (!(await pathExists(STORAGE_STATE))) {
    return false;
  }

  const stat = await fs.stat(STORAGE_STATE);
  return stat.size > 0;
}

async function prepareBookingPage(page, context = page.context()) {
  logStep(`Navigating to ${BOOKING_URL}.`);
  await page.goto(BOOKING_URL, { waitUntil: "domcontentloaded" });
  logStep(`Page loaded: ${page.url()}. Opening tennis booking if needed.`);
  await openTennisBooking(page);

  if (!(await waitForBookingPageReady(page, 8_000))) {
    logStep("Booking page is not active yet; starting/continuing login flow.");
    await completeLoginAndOpenBooking(page, context);
  } else {
    logStep("Booking page is active.");
  }
}

async function openTennisBooking(page) {
  logStep(`openTennisBooking on ${page.url()}.`);
  await page.waitForLoadState("domcontentloaded");

  if (isFacilityBookingUrl(page.url())) {
    return;
  }

  const tennisLink = page.getByRole("link", { name: /SCRC Tennis Courts/i }).first();
  const tennisButton = page.getByRole("button", { name: /SCRC Tennis Courts/i }).first();
  const tennisText = page.getByText(/SCRC Tennis Courts/i).first();

  for (const candidate of [tennisLink, tennisButton, tennisText]) {
    if (await waitForVisible(candidate, 2_000).catch(() => false)) {
      logStep("Clicking SCRC Tennis Courts entry.");
      await candidate.click();
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      return;
    }
  }

  if (await clickUclaLogon(page)) {
    logStep("Clicked UCLA Logon from openTennisBooking.");
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    return;
  }

  if (isExactUrl(page.url(), HOME_URL)) {
    logStep("At UCLA Rec home; navigating to booking URL.");
    await page.goto(BOOKING_URL, { waitUntil: "domcontentloaded" });
  }
}

function isFacilityBookingUrl(url) {
  return /\/booking\/[0-9a-f-]{20,}/i.test(url);
}

function isExactUrl(actualUrl, expectedUrl) {
  return actualUrl.replace(/\/+$/, "") === expectedUrl.replace(/\/+$/, "");
}

async function waitForBookingPageReady(page, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await isOnBookingPage(page, { log: false })) {
      await isOnBookingPage(page);
      return true;
    }

    await page.waitForTimeout(250);
  }

  await isOnBookingPage(page);
  return false;
}

async function isOnBookingPage(page, { log = true } = {}) {
  const urlLooksLikeFacilityBooking = isFacilityBookingUrl(page.url());
  const dateButtons = page.locator("button.single-date-select-button");
  const courtTabs = page
    .locator('button[role="tab"]')
    .filter({ hasText: /SCRC\s*-\s*[2-6]/i });
  const slotButtons = page.locator('button[data-slot-text]').filter({ hasText: /Book Now/i });

  const dateCount = await dateButtons.count().catch(() => 0);
  const courtCount = await courtTabs.count().catch(() => 0);
  const slotCount = await slotButtons.count().catch(() => 0);
  const hasVisibleDate = await firstVisibleLocator(dateButtons, 250).then(Boolean).catch(() => false);
  const hasVisibleCourt = await firstVisibleLocator(courtTabs, 250).then(Boolean).catch(() => false);

  const ready = urlLooksLikeFacilityBooking && hasVisibleDate && hasVisibleCourt;
  if (log) {
    logStep(
      `Booking page readiness: url=${urlLooksLikeFacilityBooking}, dates=${dateCount}, courts=${courtCount}, bookButtons=${slotCount}, ready=${ready}.`,
    );
  }

  return ready;
}

async function getVisibleBookingDates(page) {
  const dates = await page.evaluate(() => {
    const months = {
      jan: 1,
      feb: 2,
      mar: 3,
      apr: 4,
      may: 5,
      jun: 6,
      jul: 7,
      aug: 8,
      sep: 9,
      oct: 10,
      nov: 11,
      dec: 12,
    };
    const text = document.body.innerText;
    const matches = [...text.matchAll(/\b(?:SUN|MON|TUE|WED|THU|FRI|SAT)\s+([A-Z]{3})\s+(\d{1,2})\b/gi)];

    return matches
      .map((match) => ({
        month: months[match[1].toLowerCase()],
        day: Number(match[2]),
      }))
      .filter((date) => date.month && date.day);
  });

  const deduped = [];
  for (const date of dates) {
    if (!deduped.some((existing) => dateKey(existing) === dateKey(date))) {
      deduped.push(date);
    }
  }

  deduped.sort(compareDateParts);
  if (deduped.length === 0) {
    throw new Error("Could not detect booking dates on the UCLA page.");
  }

  return normalizeVisibleYears(deduped, getZonedParts());
}

function normalizeVisibleYears(dates, currentParts) {
  return dates
    .map((date) => {
      let year = currentParts.year;
      if (currentParts.month === 12 && date.month === 1) year += 1;
      if (currentParts.month === 1 && date.month === 12) year -= 1;
      return { ...date, year };
    })
    .sort(compareDateParts);
}

function validateDateInWindow(dateValue, visibleDates) {
  if (!visibleDates.some((date) => dateKey(date) === dateValue)) {
    const shown = visibleDates.map(dateKey).join(", ");
    throw new Error(`Requested date ${dateValue} is not visible on the booking page. Visible dates: ${shown}.`);
  }
}

async function selectDate(page, dateValue) {
  const target = parseCliDate(dateValue);
  const dateSelector = `button.single-date-select-button[data-year="${target.year}"][data-month="${target.month}"][data-day="${target.day}"]`;
  const matches = page.locator(dateSelector);
  const count = await matches.count().catch(() => 0);
  logStep(`Looking for date selector ${dateSelector}; found ${count} match(es).`);

  const candidate = await firstVisibleLocator(matches, 1_000);
  if (!candidate) {
    throw new Error(`Could not find date tab for ${dateValue}.`);
  }

  const beforeChecked = await candidate.getAttribute("aria-checked").catch(() => null);
  const beforeClass = await candidate.getAttribute("class").catch(() => "");
  const beforeCurrent = await candidate.getAttribute("aria-current").catch(() => null);
  logStep(
    `Clicking date tab ${dateValue}; aria-checked=${beforeChecked}, aria-current=${beforeCurrent}, class="${beforeClass}".`,
  );
  await candidate.scrollIntoViewIfNeeded().catch(() => {});
  await candidate.click({ timeout: 5_000 });
  const selected = await page
    .waitForFunction(
      ({ year, month, day }) => {
        const buttons = [...document.querySelectorAll(
          `button.single-date-select-button[data-year="${year}"][data-month="${month}"][data-day="${day}"]`,
        )];
        return buttons.some((button) => {
          const visible = button.getClientRects().length > 0;
          const selectedByAria = button.getAttribute("aria-checked") === "true";
          const selectedByCurrent = button.getAttribute("aria-current") === "date";
          const selectedByClass =
            button.classList.contains("btn-primary") &&
            !button.classList.contains("btn-outline-primary");
          return visible && (selectedByAria || selectedByCurrent || selectedByClass);
        });
      },
      target,
      { timeout: 3_000 },
    )
    .then(() => true)
    .catch(() => {});

  if (!selected) {
    logStep("Normal date click did not confirm selection; trying DOM click fallback.");
    await candidate.evaluate((button) => button.click()).catch(() => {});
    const selectedAfterDomClick = await page
      .waitForFunction(
        ({ year, month, day }) => {
          const buttons = [...document.querySelectorAll(
            `button.single-date-select-button[data-year="${year}"][data-month="${month}"][data-day="${day}"]`,
          )];
          return buttons.some((button) => {
            const visible = button.getClientRects().length > 0;
            const selectedByAria = button.getAttribute("aria-checked") === "true";
            const selectedByCurrent = button.getAttribute("aria-current") === "date";
            const selectedByClass =
              button.classList.contains("btn-primary") &&
              !button.classList.contains("btn-outline-primary");
            return visible && (selectedByAria || selectedByCurrent || selectedByClass);
          });
        },
        target,
        { timeout: 3_000 },
      )
      .then(() => true)
      .catch(() => false);

    if (!selectedAfterDomClick) {
      throw new Error(`Clicked date tab for ${dateValue}, but it did not become selected.`);
    }
  }

  const afterChecked = await candidate.getAttribute("aria-checked").catch(() => null);
  const afterClass = await candidate.getAttribute("class").catch(() => "");
  const afterCurrent = await candidate.getAttribute("aria-current").catch(() => null);
  logStep(
    `Date tab ${dateValue} selected; aria-checked=${afterChecked}, aria-current=${afterCurrent}, class="${afterClass}".`,
  );
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
}

async function selectCourt(page, court) {
  const tabs = page
    .locator('button[role="tab"]')
    .filter({ hasText: new RegExp(`SCRC\\s*-\\s*${court}`, "i") })
  const count = await tabs.count().catch(() => 0);
  logStep(`Looking for court tab SCRC - ${court}; found ${count} match(es).`);

  const tab = tabs.first();
  if (!(await waitForVisible(tab, 3_000).catch(() => false))) {
    throw new Error(`Could not find SCRC - ${court} tab.`);
  }

  const beforeSelected = await tab.getAttribute("aria-selected").catch(() => null);
  logStep(`Clicking court tab SCRC - ${court}; aria-selected before click: ${beforeSelected}.`);
  await tab.scrollIntoViewIfNeeded().catch(() => {});
  await tab.click({ timeout: 5_000 });
  const selected = await page
    .waitForFunction(
      (courtNumber) => {
        const tabs = [...document.querySelectorAll('button[role="tab"]')];
        const tab = tabs.find((candidate) =>
          new RegExp(`SCRC\\s*-\\s*${courtNumber}`, "i").test(candidate.textContent ?? ""),
        );
        return tab?.getAttribute("aria-selected") === "true";
      },
      court,
      { timeout: 2_000 },
    )
    .then(() => true)
    .catch(() => false);

  if (!selected) {
    logStep(`Normal court click did not confirm SCRC - ${court}; trying DOM click fallback.`);
    await tab.evaluate((button) => button.click()).catch(() => {});
    await page.waitForTimeout(500);
  }

  const afterSelected = await tab.getAttribute("aria-selected").catch(() => null);
  logStep(`Court tab SCRC - ${court} selected state after click: ${afterSelected}.`);
}

async function findSlotCard(page, timeValue) {
  const label = buildTimeLabel(timeValue).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = page.getByText(new RegExp(`^\\s*${label}\\s*$`, "i")).first();

  if (!(await waitForVisible(heading, 2_000).catch(() => false))) {
    return null;
  }

  return heading.locator("xpath=ancestor::*[.//button or .//a or .//input][1]");
}

async function getBookNowControl(slotCard, timeValue) {
  const button = slotCard.getByRole("button", { name: /Book Now/i }).first();
  if (
    (await waitForVisible(button, 250).catch(() => false)) &&
    (await controlMatchesSlot(button, timeValue))
  ) {
    return button;
  }

  const link = slotCard.getByRole("link", { name: /Book Now/i }).first();
  if (
    (await waitForVisible(link, 250).catch(() => false)) &&
    (await controlMatchesSlot(link, timeValue))
  ) {
    return link;
  }

  const input = slotCard.locator('input[value*="Book Now" i]').first();
  if (
    (await waitForVisible(input, 250).catch(() => false)) &&
    (await controlMatchesSlot(input, timeValue))
  ) {
    return input;
  }

  return null;
}

async function controlMatchesSlot(control, timeValue) {
  const label = buildTimeLabel(timeValue);
  return control
    .evaluate(
      (element, expectedLabel) =>
        element.getAttribute("data-slot-text") === expectedLabel ||
        (element.getAttribute("aria-label") ?? "").includes(expectedLabel) ||
        (element.getAttribute("value") ?? "").includes(expectedLabel),
      label,
    )
    .catch(() => false);
}

async function getBookNowControlForSlot(page, { dateValue, timeValue, court }) {
  const label = buildTimeLabel(timeValue);
  logStep(`Looking for Book Now button with slot "${label}" on SCRC - ${court}.`);
  const exactForCourt = page
    .locator(
      `button[data-slot-text="${cssString(label)}"][aria-label*="SCRC - ${court}"]`,
    )
    .filter({ hasText: /Book Now/i });

  const visibleForCourt = await firstVisibleLocator(exactForCourt);
  if (visibleForCourt) {
    logStep(`Found visible court-specific Book Now button for SCRC - ${court}.`);
    return visibleForCourt;
  }

  const exactVisible = page
    .locator(`button[data-slot-text="${cssString(label)}"]`)
    .filter({ hasText: /Book Now/i });

  const visibleExact = await firstVisibleLocator(exactVisible);
  if (visibleExact) {
    logStep(`Found visible slot Book Now button for "${label}" without court-specific filter.`);
    return visibleExact;
  }

  const courtCount = await exactForCourt.count().catch(() => 0);
  const slotCount = await exactVisible.count().catch(() => 0);
  logStep(
    `  Selector debug for ${dateValue} ${label} SCRC - ${court}: ${courtCount} court-specific matches, ${slotCount} slot matches.`,
  );

  return null;
}

function cssString(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function tryCourtsOnPage(page, { dateValue, timeValue, eligibleCourts, dryRun, silentNoAvailable = false }) {
  logStep(`Selecting ${dateValue} and checking ${buildTimeLabel(timeValue)}.`);
  await selectDate(page, dateValue);

  for (const court of eligibleCourts) {
    logStep(`Checking SCRC - ${court}.`);
    await selectCourt(page, court);
    const directBookNow = await getBookNowControlForSlot(page, { dateValue, timeValue, court });
    if (directBookNow) {
      if (dryRun) {
        logStep(`Dry run: ${dateValue} ${timeValue} is available on SCRC - ${court}.`);
        return { booked: false, available: true, court };
      }

      logStep(`Book Now found on SCRC - ${court}; clicking.`);
      await directBookNow.scrollIntoViewIfNeeded().catch(() => {});
      await directBookNow.click({ timeout: 5_000 });
      await verifyBookingResult(page);
      logStep(`Booked ${dateValue} ${timeValue} on SCRC - ${court}.`);
      return { booked: true, available: true, court };
    }

    const slotCard = await findSlotCard(page, timeValue);
    if (!slotCard) {
      logStep(`Slot ${buildTimeLabel(timeValue)} not shown on SCRC - ${court}.`);
      continue;
    }

    const bookNow = await getBookNowControl(slotCard, timeValue);
    if (!bookNow) {
      logStep(`Slot found on SCRC - ${court}, but Book Now is not available.`);
      continue;
    }

    if (dryRun) {
      logStep(`Dry run: ${dateValue} ${timeValue} is available on SCRC - ${court}.`);
      return { booked: false, available: true, court };
    }

    logStep(`Book Now found on SCRC - ${court}; clicking.`);
    await bookNow.scrollIntoViewIfNeeded().catch(() => {});
    await bookNow.click({ timeout: 5_000 });
    await verifyBookingResult(page);
    logStep(`Booked ${dateValue} ${timeValue} on SCRC - ${court}.`);
    return { booked: true, available: true, court };
  }

  if (!silentNoAvailable) {
    logStep(`No available court found for ${dateValue} ${timeValue}.`);
  }
  return { booked: false, available: false, court: null };
}

async function verifyBookingResult(page) {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  const confirmation = page
    .getByText(/confirmed|success|reservation|booking complete|thank you/i)
    .first();
  const stillBookNow = page.getByRole("button", { name: /Book Now/i }).first();

  const confirmed = await waitForVisible(confirmation, 8_000).catch(() => false);
  if (confirmed) {
    return;
  }

  const bookButtonStillVisible = await waitForVisible(stillBookNow, 500).catch(() => false);
  if (bookButtonStillVisible) {
    throw new Error("Clicked Book Now, but no confirmation appeared.");
  }
}

async function waitUntilLoginWindow(releaseDate) {
  const loginAt = new Date(releaseDate.getTime() - OPEN_SOON_LEAD_MS);

  if (Date.now() < loginAt.getTime()) {
    logStep(`Waiting until ${loginAt.toLocaleString()} before opening Chromium and logging in.`);
    await sleepUntil(loginAt);
  }
}

async function waitUntilReleaseWindow(releaseDate) {
  const pollAt = new Date(releaseDate.getTime() - POLL_LEAD_MS);

  if (Date.now() < pollAt.getTime()) {
    logStep(`Booking should release at ${releaseDate.toLocaleString()}; polling starts shortly before.`);
    await sleepUntil(pollAt);
  }
}

async function setupPollingPages(context, { dateValue, eligibleCourts }) {
  logStep(`Opening ${eligibleCourts.length} warm polling page(s): ${eligibleCourts.map((court) => `SCRC - ${court}`).join(", ")}.`);
  return Promise.all(
    eligibleCourts.map(async (court) => {
      const page = await context.newPage();
      logStep(`Polling setup for SCRC - ${court}.`);
      await prepareBookingPage(page);
      await selectDate(page, dateValue);
      await selectCourt(page, court);
      return { page, court };
    }),
  );
}

async function pollCourtsUntilBooked(context, { dateValue, timeValue, eligibleCourts, dryRun, pages }) {
  const pollingPages =
    pages ??
    (await setupPollingPages(context, {
      dateValue,
      eligibleCourts,
    }));

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    logStep("Polling all court pages for Book Now.");
    const attempts = await Promise.all(
      pollingPages.map(async ({ page, court }) => {
        logStep(`Refreshing SCRC - ${court} polling page.`);
        await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        if (!(await waitForBookingPageReady(page, 8_000))) {
          logStep(`SCRC - ${court} polling page is not ready after refresh; reopening booking page.`);
          await prepareBookingPage(page);
        }
        logStep(`Refresh resets the date tab; reselecting ${dateValue} on SCRC - ${court}.`);
        await selectDate(page, dateValue);
        await selectCourt(page, court);
        const directBookNow = await getBookNowControlForSlot(page, { dateValue, timeValue, court });
        if (directBookNow) return { page, court, bookNow: directBookNow };

        const slotCard = await findSlotCard(page, timeValue);
        if (!slotCard) return null;
        const bookNow = await getBookNowControl(slotCard, timeValue);
        return bookNow ? { page, court, bookNow } : null;
      }),
    );

    const available = attempts.find(Boolean);
    if (available) {
      if (dryRun) {
        logStep(`Dry run: ${dateValue} ${timeValue} is available on SCRC - ${available.court}.`);
        return { booked: false, available: true, court: available.court };
      }

      logStep(`Book Now found during polling on SCRC - ${available.court}; clicking.`);
      await available.bookNow.scrollIntoViewIfNeeded().catch(() => {});
      await available.bookNow.click({ timeout: 5_000 });
      await verifyBookingResult(available.page);
      logStep(`Booked ${dateValue} ${timeValue} on SCRC - ${available.court}.`);
      return { booked: true, available: true, court: available.court };
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  logStep(`No available court found for ${dateValue} ${timeValue}.`);
  return { booked: false, available: false, court: null };
}

function sleepUntil(date) {
  const delay = Math.max(0, date.getTime() - Date.now());
  return new Promise((resolve) => setTimeout(resolve, delay));
}

async function saveDiagnostic(page, name) {
  try {
    await fs.mkdir(ARTIFACT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const screenshotPath = path.join(ARTIFACT_DIR, `${stamp}-${name}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    console.error(`Saved diagnostic screenshot: ${path.relative(__dirname, screenshotPath)}`);
  } catch {
    // Diagnostics should not hide the original booking error.
  }
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));

  if (!command || command === "--help" || command === "-h" || options.help) {
    console.log(usage());
    return;
  }

  if (command === "login") {
    await runLogin();
    return;
  }

  if (command === "book") {
    await runBook(options);
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
