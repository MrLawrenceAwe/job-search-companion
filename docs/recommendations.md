# Indeed suggestions

A scheduled Codex check reads the personalised **Jobs for you** homepage every
30 minutes in the built-in browser. It inspects up to 30 rendered cards, prioritises
Welwyn Garden City, Hatfield and fully remote jobs, then collects up to five and
opens their detail panes inside that hidden tab to read full descriptions. It
never opens a sign-in or verification window. Sign-out, a challenge, or uncertain
account access invalidates the batch and ends that run quietly. Later scheduled
runs may check access again without prompting.

The extension displays one compact stack of up to five jobs in the top-right corner
per 30 minutes over an ordinary HTTP or
HTTPS webpage. Its isolated content script checks page visibility and displays
its own closed shadow tree; it does not inspect forms, passwords, or page content.
It does not focus controls, play sounds, show OS notifications or open a job tab
unless the user clicks **Open job**. Chrome's internal pages, the Web Store, and
other restricted pages cannot host the card. Existing pages need refreshing after
extension reload to load a new content script.

## The card

Deliveries are at least 30 minutes apart and alternate between new Indeed
recommendations and saved **To apply** reminders when both sources are ready.
If the next source has no eligible jobs, the other fills the slot. When its
eligible jobs are all still being checked, delivery waits for a later poll.
The next source and reminder rotation persist across restarts. Reminders use the
same eligible Indeed analyses as the To apply list: **Use as is** and **Edit CV**,
excluding applied, unsuitable, Indeed-dismissed and known expired jobs. Previously
reminded jobs rotate behind jobs not yet reminded; the 30-day new-job history does
not suppress reminders. Saved reminders can appear even when the feed is unavailable.
The card identifies **To apply**, shows the saved verdict, and offers **Open analysis** to reopen that assessment instead of starting another one. Snooze pauses
both sources. A job in To apply is excluded from new recommendations.

New **Do not apply yet** assessments can automatically mark a job unsuitable.
See [application-mark rules](usage.md#track-applications) for preservation and
clearing behaviour.

The card automatically follows the browser/system light or dark preference and
updates when that preference changes. It does not copy custom Chrome theme colours
or the host website's theme. Blocker counts and findings stay red in either mode.

Welwyn Garden City, Hatfield and remote jobs take priority over other locations.
Indeed's order is retained within each group. Priority uses the location field;
mentioning a town in a job title does not make it local. Hybrid work elsewhere
does not count as fully remote. A single priority match is sufficient.
When multiple jobs are available, **Previous/Next** controls browse the stack
without opening extra popups. Acting on a job advances to the next remaining job.

Before offering a candidate, the worker requests a blocker check from the local
bridge using the captured description, existing checker settings and current
profile/CV evidence. **Checking** stays in the background. A completed check shows
an expandable **N potential blockers** count with requirement quotes and
explanations. Saved review overrides apply only when the job, description hash,
evidence hash, model, reasoning level and check timestamp match. A new check
resets them. If all findings are overridden, the card says so explicitly.
A failed/unavailable check or
incomplete description is explicitly labelled; it never becomes a zero-blocker
count, and the job is still offered. These checks do not claim a full CV fit verdict.
Reminders also request a check before display. If the current collected feed lacks
that saved job's full description, its blocker check is labelled unavailable rather
than treating its saved CV Fit Advisor verdict as a zero-blocker result.

The card provides:

- **Open job**: open the canonical Indeed job in a new tab.
- **Analyse with CV Fit Advisor**: submit that job through the existing bridge
  workflow. The card waits for submission status and displays confirmation,
  an unsent draft notice, or an error before **Continue** advances the stack.
  Uncertain sends warn you to check Codex before retrying. This action may open Codex.
- **Mark as unsuitable**: save the local unsuitable mark, then show the next job,
  or close the card when none remain.
- **Dismiss**: remove the current suggestion without marking the job unsuitable,
  then show the next job, or close the card when none remain.
- **Snooze**: close the card and pause suggestions for 1, 2, 3, 4, or 5 hours.
  The deadline is persisted across browser/worker restarts. Collection continues.

Applied, unsuitable and known Indeed applied/dismissed jobs are omitted.
New suggestions shown on a visible page are skipped for 30 days, with a history
of up to 1,000 jobs. If the page leaves before the card is shown, those jobs can
be offered again. Cards shown in different tabs remain actionable independently.
Saved To apply reminders use the separate rotation described above.
Turn off **Show job suggestions and reminders** in extension settings to disable
card delivery immediately. Pause the Codex schedule to stop collection.

## Local connection

The built-in browser is a Codex tool, not an API the Chrome extension can call.
Collection requires the scheduled Codex chat and local app to be available. No
Chrome debugger or API Anything operation is used for scheduled collection.
The Mac must be on and awake with Codex running; collection cannot run while it
is shut down or asleep. Closing the lid normally sleeps the Mac, unless an awake
configuration such as external-display mode keeps it running.

The collector passes a bounded JSON batch as stdin to:

```sh
node scripts/import-recommendations.js < /path/to/private-batch.json
```

The batch has `status: "ready"`, `signedIn: true`, `feedHeading: "Jobs for you"`,
and `jobs`. Each job needs `jobUrl`, `title`, `company`, `location`, `pay`,
`description`, and `descriptionComplete`. Missing optional text is an empty string.
A full description must be verified against the selected job's identity; partial
or unavailable descriptions use `descriptionComplete: false`. Job keys come from
rendered cards, never guessed values or advertising URLs. URLs must be canonical
UK Indeed `/viewjob?jk=...` URLs. Import normalises equivalent URLs and keeps
only the first record for each job key. At most 30 records and 500 KB of input
are accepted.

`{"status":"unavailable"}`, `{"status":"signed_out"}` or `{"status":"blocked"}`
clears the previous batch. Invalid input also invalidates it.
The private batch lives in
`~/Library/Application Support/Job Search Companion/recommendations.json`, expires
after one hour and contains job metadata/descriptions, not credentials or cookies.
The authenticated bridge exposes metadata at `GET /suggestions` and one candidate's
blocker check keyed by job ID at `GET /suggestions/<job-key>/check`. The page card
receives job metadata and check summaries. A visible page can request a poll on
the one-minute timer, when it becomes visible, or when it is shown or restored.
The worker applies one shared 30-minute delivery cooldown across tabs and
persists the cooldown, snooze and history across restarts.

## Installation and verification

Create the collector schedule separately from the bridge installation. The
**Show job suggestions and reminders** switch controls card delivery. Saved
To apply reminders can appear without a collector.

To configure collection:

1. Use a local Codex task with this repository as its workspace, with access to
   the built-in browser and local commands. Sign in to Indeed separately before
   running collection; the collector must stop at sign-in or verification screens.
2. Ask Codex to schedule that task every 30 minutes with the following collection
   instructions (use the repository's absolute path if its workspace differs):

   > Read the signed-in UK Indeed Jobs for you feed in a hidden built-in browser
   > tab. Inspect up to 30 rendered cards. Prioritise Welwyn Garden City, Hatfield
   > and fully remote locations, preserving feed order within each group. Collect
   > up to five jobs, opening their detail panes in that hidden tab. Verify each
   > description belongs to its rendered job key. Follow the JSON contract in
   > docs/recommendations.md and pass the batch on stdin to
   > node scripts/import-recommendations.js from this repository. Use a private
   > temporary JSON file if needed and remove it afterwards. Do not open sign-in
   > or verification windows. On sign-out, verification or uncertain access,
   > import signed_out, blocked or unavailable status respectively to invalidate
   > the previous batch, then end the run. Do not submit applications or CV tasks.

3. Review the saved schedule to confirm its interval, workspace and instructions.
   Run it once and check that the import reports success. Keep the Mac awake and
   Codex running for subsequent collection. Pause this schedule to stop collection.

Build, restart the bridge, reload the same unpacked extension and refresh the
webpage used for the card. Chrome may require approval for displaying the card
across websites. No OS notification permission is needed.

Tests cover feed validation/expiry, quiet sign-out, completed/failed/pending checks,
blocker disclosure, action binding, mark filtering, persistent cooldown/snooze,
closed-shadow rendering, escaped page text and preservation of typing focus.
A hidden signed-in feed and restart persistence were verified on 2026-10-29.
Future session expiry remains controlled by Indeed.
