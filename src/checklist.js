/**
 * checklist.js — the project turnover & completion checklist (Rev 2).
 *
 * Source of truth: the "FWT Project Turnover & Completion Checklist (Rev 2)"
 * sheet. Keep the two in step when wording changes.
 *
 * Three layers (see the Checklist tab):
 *   1. STANDARD — the same on every job: Pre-Con → Turnover → Rough-In →
 *      Trim-Out → Programming → Closeout.
 *   2. SYSTEM ADD-ONS — added automatically from the job's Systems field.
 *   3. JOB ITEMS — one-offs a PM adds to this job only.
 *
 * Every item has an OWNER (and optionally `with`, other owners who share it):
 *   est · des · pm   — estimator / designer / PM (admins)
 *   field            — foreman
 *   tech             — programming tech
 *   office           — billing / admin
 * Foremen and techs see field + tech items under "My items".
 *
 * HOLD items are the stop points. Most are tied to a board phase (`gate`):
 * moving the job into that phase with the hold still open asks first.
 * AUTO items are checked by the app itself from the job's data.
 *
 * Item ids are permanent: ticks are stored by id on the project
 * (project.checklist.items[id]). `was` lists Rev 1 ids an item replaced, so
 * jobs started on Rev 1 keep their ticks, notes and N/A marks. Never reuse
 * an id for a different item.
 *
 * Stored on the project:
 *   checklist.items[id]  = { done, by, at, note }
 *   checklist.na[id]     = { by, at }            not applicable to this job
 *   checklist.custom[id] = { text, detail, phase, owner, hold, by, at }
 */

export const CHECK_PHASES = [
  { id: "precon",   label: "Pre-con",                         short: "Pre-con" },
  { id: "turnover", label: "Turnover",                        short: "Turnover" },
  { id: "roughin",  label: "Rough-in",                        short: "Rough-in" },
  { id: "trim",     label: "Trim-out",                        short: "Trim" },
  { id: "program",  label: "Programming & commissioning",     short: "Program" },
  { id: "closeout", label: "Closeout",                        short: "Closeout" },
];
// Rev 1 phases → Rev 2 (for job items added before the switch)
const OLD_PHASE = { kickoff: "turnover", inspect: "program" };

export const OWNERS = {
  est:    { label: "Estimator", color: "#a855f7" },
  des:    { label: "Designer",  color: "#ec4899" },
  pm:     { label: "PM",        color: "#8b5cf6" },
  field:  { label: "Foreman",   color: "#69BE28" },
  tech:   { label: "Tech",      color: "#14b8a6" },
  office: { label: "Office",    color: "#3b82f6" },
};
const CREW = new Set(["field", "tech"]);

/* ── 1. Standard: every job ───────────────────────────────────── */
export const STANDARD_ITEMS = [
  // Pre-con
  { id: "pc-bidlog", phase: "precon", owner: "est", text: "Lead logged in bid log: bid due date, decision maker, walk date" },
  { id: "pc-walk", phase: "precon", owner: "est",
    text: "Site walk done with photos", detail: "Every existing device, head-end, MDF/IDF, pathway, ceiling type and door condition." },
  { id: "pc-survey", phase: "precon", owner: "est", with: ["des"],
    text: "Retrofit survey of the existing system",
    detail: "Manufacturer/models, panel and port locations, cable types, what's reused vs. replaced vs. demo'd, existing credential format and facility code, who holds the admin login and licenses. N/A on new construction." },
  { id: "pc-scope", phase: "precon", owner: "est", text: "Scope written per system with Field Devices and Headend Devices lists" },
  { id: "pc-excl", phase: "precon", owner: "est",
    text: "Exclusions checked", detail: "120V power, conduit, patch/paint, door hardware, fire alarm programming, permits, after-hours, lifts, ISP/internet." },
  { id: "pc-takeoff", phase: "precon", owner: "est",
    text: "Takeoff complete in the current template",
    detail: "Labor split Rough-In / Trim / Head End / Programming / PM / Travel; project costs (permit, rentals, per diem, shipping) carried." },
  { id: "pc-pw", phase: "precon", owner: "est", text: "Prevailing wage determination made and noted" },
  { id: "pc-lead", phase: "precon", owner: "est", text: "Lead times checked; long-lead items called out in the proposal" },
  { id: "pc-rmr", phase: "precon", owner: "est", was: ["p-rmr"],
    text: "RMR carried: cloud licenses, monitoring, service agreement and term" },
  { id: "pc-review", phase: "precon", owner: "pm", hold: true,
    text: "Proposal peer-reviewed before it goes out", detail: "Scope vs. takeoff vs. price vs. exclusions — second set of eyes." },
  { id: "pc-sent", phase: "precon", owner: "est", text: "Proposal sent; follow-up date set" },
  { id: "pc-signed", phase: "precon", owner: "est", with: ["office"], hold: true, gate: "installation", auto: "po",
    text: "Signed proposal, contract or PO on the job",
    detail: "Enter it on Overview → Edit → PO / Contract #, or upload the signed contract to Docs with type Contract." },
  { id: "pc-terms", phase: "precon", owner: "office",
    text: "Contract terms reviewed", detail: "Retainage, payment terms, insurance/COI, vendor packet, W-9, liquidated damages." },
  { id: "pc-deposit", phase: "precon", owner: "office", text: "Deposit / mobilization invoice sent per payment terms" },
  { id: "pc-design", phase: "precon", owner: "des",
    text: "Design drawings complete", detail: "Device layout, riser, rack/head-end elevation, typical door and device wiring details." },
  { id: "pc-hardware", phase: "precon", owner: "des",
    text: "Door hardware coordinated per opening",
    detail: "Lock type, power transfer, REX, DPS, who supplies hardware; fire alarm release and egress confirmed with AHJ / FA vendor. N/A if no doors." },
  { id: "pc-network", phase: "precon", owner: "des", was: ["k-network"],
    text: "Network requirements confirmed with customer IT",
    detail: "VLAN/IP range or DHCP, internet and firewall needs, PoE budget, rack space, host PC specs." },
  { id: "pc-submittals", phase: "precon", owner: "des", with: ["pm"], hold: true, gate: "installation",
    text: "Submittals sent and approved", detail: "Mark N/A if none required. Note who approved them." },
  { id: "pc-permit", phase: "precon", owner: "pm", auto: "permit", was: ["i-permit"],
    text: "Permit requirement determined (L&I / city) and permit applied for",
    detail: "Enter it on Overview → Edit → Permit # / AHJ and this checks itself. Mark N/A if no permit is required." },
  { id: "pc-gate", phase: "precon", owner: "pm", hold: true, gate: "installation",
    text: "GATE: contract signed, design approved, deposit in → ready for turnover" },

  // Turnover
  { id: "to-job", phase: "turnover", owner: "pm", text: "Job set up with job # and PIF complete (incl. prevailing wage flag)" },
  { id: "to-scope", phase: "turnover", owner: "pm", auto: "scopedocs",
    text: "Scope, drawings and proposal on the job for the crew",
    detail: "Full scope on the job and docs set to Field visibility — the crew reads these in Field Mode." },
  { id: "to-internal", phase: "turnover", owner: "pm", with: ["est", "des"], hold: true, gate: "installation", was: ["k-handoff"],
    text: "Internal turnover meeting held",
    detail: "Scope, exclusions, assumptions, site photos, budget hours, known risks, promises made to the customer. Log open questions as job items." },
  { id: "to-budget", phase: "turnover", owner: "pm", auto: "hours", text: "Budget hours loaded by phase" },
  { id: "to-order", phase: "turnover", owner: "pm", was: ["k-material"],
    text: "BOM finalized against approved design; material ordered",
    detail: "Quantities confirmed against the proposal and site walk before release. POs logged with expected ship dates." },
  { id: "to-received", phase: "turnover", owner: "pm", with: ["field"], was: ["k-received"],
    text: "Material received, checked against packing slips and kitted",
    detail: "Kit by area or door. Photograph damage on arrival; track shortages." },
  { id: "to-schedule", phase: "turnover", owner: "pm", auto: "scheduled",
    text: "Crew scheduled; work hours and after-hours/noise restrictions noted" },
  { id: "to-access", phase: "turnover", owner: "pm", auto: "siteaccess",
    text: "Site access info on the job",
    detail: "Contacts and phones, keys/badges, gate codes, parking, dock/elevator, escort needs, ceiling access, asbestos survey for older buildings. Lives in Site Info." },
  { id: "to-permit", phase: "turnover", owner: "pm", hold: true, gate: "installation",
    text: "Permit issued and on site", detail: "Mark N/A if no permit is required." },
  { id: "to-rentals", phase: "turnover", owner: "pm", text: "Lifts, rentals and special tools reserved" },
  { id: "to-safety", phase: "turnover", owner: "pm", with: ["field"], was: ["k-safety"],
    text: "Safety: JHA / site safety plan, GC orientation, PPE; lift certs current" },
  { id: "to-cutover", phase: "turnover", owner: "pm", hold: true, gate: "installation",
    text: "Retrofit cutover plan agreed with the customer",
    detail: "What goes down when and for how long, temporary security, credential migration. N/A on new construction." },
  { id: "to-fm-meeting", phase: "turnover", owner: "pm", with: ["field"], hold: true, gate: "installation",
    text: "Foreman turnover meeting",
    detail: "Latest drawings, scope, exclusions, budget hours by phase, material locations, schedule, site rules, customer expectations." },
  { id: "to-fm-walk", phase: "turnover", owner: "field", was: ["k-walk"],
    text: "Foreman pre-start walk; conflicts reported to PM before start",
    detail: "Verify device locations and pathways against the drawings." },
  { id: "to-prephotos", phase: "turnover", owner: "field", was: ["k-prephotos"],
    text: "Pre-existing condition photos before any work",
    detail: "Ceilings, walls, existing damage, every device being replaced, the head-end, every surface we'll penetrate." },
  { id: "to-reuse", phase: "turnover", owner: "field", was: ["k-reuse"],
    text: "Existing equipment we're reusing tested and documented",
    detail: "Reused devices aren't warranted — photograph and note condition before we rely on them. N/A if nothing is reused." },
  { id: "to-notice", phase: "turnover", owner: "pm", text: "Start notice sent to customer: who's on site, dates, point of contact" },
  { id: "to-gate", phase: "turnover", owner: "pm", hold: true, gate: "installation",
    text: "GATE: material on hand, permit in, crew briefed → mobilize" },

  // Rough-in
  { id: "ri-logs", phase: "roughin", owner: "field", text: "Daily log submitted every day", detail: "Crew, hours by phase, work done, issues, photos." },
  { id: "ri-redline", phase: "roughin", owner: "field", was: ["r-asbuilt"],
    text: "Deviations red-lined on the field set the same day" },
  { id: "ri-noco", phase: "roughin", owner: "field", hold: true,
    text: "Out-of-scope work or customer add-ons reported to PM BEFORE doing it",
    detail: "No CO, no work. Check this once the crew has been told; uncheck and note it if it gets missed." },
  { id: "ri-co", phase: "roughin", owner: "pm", was: ["c-cos"],
    text: "Change orders written, priced and signed before the extra work proceeds" },
  { id: "ri-label", phase: "roughin", owner: "field", was: ["r-label"], text: "Cable labeled both ends as it's pulled" },
  { id: "ri-firestop", phase: "roughin", owner: "field", was: ["r-seal"],
    text: "Rated penetrations firestopped; disturbed existing firestop restored" },
  { id: "ri-photos", phase: "roughin", owner: "field", was: ["r-photos"],
    text: "Photos of all in-wall / above-ceiling work before close-in" },
  { id: "ri-hours", phase: "roughin", owner: "pm", text: "Hours vs. budget checked at ~50% of rough-in; overrun flagged" },
  { id: "ri-clean", phase: "roughin", owner: "field", text: "Ceiling tiles back, work area cleaned daily, customer property protected" },
  { id: "ri-inspect", phase: "roughin", owner: "field", hold: true, gate: "punch-list", was: ["i-rough"],
    text: "Rough-in / cover inspection passed",
    detail: "Record inspector, date and result in the note. N/A if not permitted." },
  { id: "ri-invoice", phase: "roughin", owner: "office", text: "Progress / milestone invoice sent" },
  { id: "ri-gate", phase: "roughin", owner: "pm", with: ["field"], hold: true, gate: "punch-list",
    text: "GATE: rough-in walk with PM; punch items logged → release to trim" },

  // Trim-out
  { id: "tr-mount", phase: "trim", owner: "field", was: ["t-devices"], text: "Devices mounted, level and secured per drawings and manufacturer spec" },
  { id: "tr-term", phase: "trim", owner: "field", text: "Terminations complete and tested" },
  { id: "tr-headend", phase: "trim", owner: "field", was: ["t-headend"],
    text: "Head-end / rack installed, dressed, labeled and clean; photo taken" },
  { id: "tr-power", phase: "trim", owner: "field", was: ["t-power"],
    text: "Power supplies, UPS and batteries installed (batteries dated); 120V confirmed live" },
  { id: "tr-removal", phase: "trim", owner: "field", was: ["c-return"],
    text: "Retrofit: old devices removed, holes covered, salvage handled per contract",
    detail: "Removed equipment returned to the customer with a signed receipt, or disposed per contract. N/A if nothing removed." },
  { id: "tr-devsched", phase: "trim", owner: "field", was: ["p-schedule"],
    text: "Device schedule updated as installed: location, model, serial, MAC" },
  { id: "tr-redlines", phase: "trim", owner: "field", text: "Red-lines complete and turned in to PM / designer" },
  { id: "tr-gate", phase: "trim", owner: "pm", with: ["field"], hold: true, gate: "punch-list",
    text: "GATE: trim walk with PM; punch list created → release to programming" },

  // Programming & commissioning
  { id: "pr-data", phase: "program", owner: "pm", hold: true,
    text: "Customer programming data collected",
    detail: "Users, schedules, access groups, door/camera/zone names, call lists, IP assignments." },
  { id: "pr-firmware", phase: "program", owner: "tech", text: "Firmware updated on all devices" },
  { id: "pr-defaults", phase: "program", owner: "tech",
    text: "Default passwords changed; credentials saved in the FWT vault", detail: "Never sent in plain text." },
  { id: "pr-program", phase: "program", owner: "tech", text: "Systems programmed per the collected data" },
  { id: "pr-test", phase: "program", owner: "tech", with: ["field"], hold: true, gate: "closeout", was: ["p-test"],
    text: "Every device tested end-to-end and recorded on the test sheet" },
  { id: "pr-integrations", phase: "program", owner: "tech",
    text: "Integrations tested", detail: "Fire alarm release, elevator, intercom-to-access, video-to-access. N/A if none." },
  { id: "pr-cutover", phase: "program", owner: "pm", with: ["tech"],
    text: "Retrofit cutover done; old system shut down only after the new one is verified", detail: "N/A on new construction." },
  { id: "pr-accounts", phase: "program", owner: "tech",
    text: "Customer admin account created; FWT dealer/service access retained" },
  { id: "pr-walkthrough", phase: "program", owner: "pm", text: "Customer walkthrough / acceptance test performed" },
  { id: "pr-final", phase: "program", owner: "pm", hold: true, gate: "closeout", was: ["i-final"],
    text: "Final inspection passed; signed card in Docs", detail: "N/A if not permitted." },
  { id: "pr-punch", phase: "program", owner: "pm", with: ["field"], hold: true, gate: "closeout",
    text: "Punch list complete and verified by PM" },
  { id: "pr-gate", phase: "program", owner: "pm", hold: true, gate: "closeout",
    text: "GATE: substantial completion notice sent to customer in writing" },

  // Closeout
  { id: "co-asbuilts", phase: "closeout", owner: "des", with: ["pm"], text: "As-builts produced from red-lines" },
  { id: "co-package", phase: "closeout", owner: "pm", hold: true, gate: "warranty", was: ["c-asbuilts"],
    text: "Closeout package delivered",
    detail: "As-builts, device schedule, test reports, manuals/cut sheets, programming backup, warranty letter — all in Docs." },
  { id: "co-creds", phase: "closeout", owner: "pm", was: ["c-credentials"],
    text: "Credentials / IP sheet handed over securely", detail: "Vault share or in person, not plain email. Customer logs in on their own." },
  { id: "co-training", phase: "closeout", owner: "pm", hold: true, gate: "warranty", was: ["c-training"],
    text: "Customer training done; signed sign-off with attendee names", detail: "Admin and end users." },
  { id: "co-licenses", phase: "closeout", owner: "pm", text: "Customer is owner of cloud accounts/licenses; renewal dates recorded" },
  { id: "co-acceptance", phase: "closeout", owner: "pm", hold: true, gate: "warranty",
    text: "Certificate of completion / customer acceptance signed" },
  { id: "co-final-invoice", phase: "closeout", owner: "office", was: ["c-final-invoice"],
    text: "Final invoice sent; retainage billed with release date noted", detail: "Only after training and sign-off. Check sales tax if taxable." },
  { id: "co-rmr", phase: "closeout", owner: "office", text: "RMR, monitoring or service agreement executed and billing set up", detail: "N/A if none." },
  { id: "co-warranty", phase: "closeout", owner: "pm", was: ["c-warranty"],
    text: "Warranty start date and term logged; warranty letter issued", detail: "Reused equipment excluded in writing." },
  { id: "co-returns", phase: "closeout", owner: "pm", text: "Leftover material returned to stock/vendor; rentals off-rented" },
  { id: "co-jobcost", phase: "closeout", owner: "pm", text: "Job cost review: estimated vs. actual hours by phase and material" },
  { id: "co-debrief", phase: "closeout", owner: "pm", with: ["est", "field"], was: ["c-debrief"],
    text: "15-minute lessons-learned debrief; unit-hour corrections sent to estimating" },
  { id: "co-archive", phase: "closeout", owner: "pm", auto: "warranty", was: ["c-warranty-move"],
    text: "Job folder complete; job moved to Warranties" },
  { id: "co-followup", phase: "closeout", owner: "pm", text: "30-day check-in with customer scheduled" },
];

/* ── 2. System add-ons: from the job's Systems field ──────────── */
export const SYSTEM_ITEMS = {
  "Structured Cabling": [
    { id: "sc-type", phase: "roughin", owner: "field", text: "Cable type matches spec and space rating (plenum / riser / outdoor)" },
    { id: "sc-support", phase: "roughin", owner: "field", was: ["r-support"],
      text: "Supported on J-hooks at proper spacing — nothing on the grid or tied to other trades" },
    { id: "sc-sep", phase: "roughin", owner: "field", text: "Separation from power and EMI sources kept" },
    { id: "sc-bend", phase: "roughin", owner: "field", text: "Bend radius and pull tension respected; Velcro, not zip ties" },
    { id: "sc-length", phase: "roughin", owner: "field", text: "Run lengths checked (horizontal ≤ 90 m / 295 ft); long runs flagged first" },
    { id: "sc-loops", phase: "roughin", owner: "field", text: "Service loops left at TR and device per FWT standard" },
    { id: "sc-scheme", phase: "roughin", owner: "field", text: "Labeled both ends per labeling scheme (TR-Panel-Port)" },
    { id: "sc-sleeves", phase: "roughin", owner: "field", text: "Sleeves at wall penetrations; rated penetrations firestopped" },
    { id: "sc-abandoned", phase: "roughin", owner: "field", text: "Abandoned cable identified; removed if required by contract/code" },
    { id: "sc-boxes", phase: "roughin", owner: "field", text: "Backboxes / LV rings at correct heights" },
    { id: "sc-term", phase: "trim", owner: "field", text: "Jacks and panels terminated to project standard (T568B unless noted), same both ends" },
    { id: "sc-faceplates", phase: "trim", owner: "field", was: ["sc-label"], text: "Faceplates installed and labeled; patch panels labeled to match" },
    { id: "sc-bond", phase: "trim", owner: "field", was: ["sc-rack"], text: "Rack/cabinet bonded to building ground (TGB/TMGB); photos front and rear" },
    { id: "sc-mgmt", phase: "trim", owner: "field", text: "Cable managers installed; patch cords dressed and color-coded" },
    { id: "sc-certify", phase: "program", owner: "field", hold: true, gate: "closeout", was: ["sc-cert"],
      text: "Every link certified (Fluke DSX or equal) to the specified standard — all PASS" },
    { id: "sc-retest", phase: "program", owner: "field", text: "Failures re-terminated and re-tested; marginal passes reviewed by PM" },
    { id: "sc-fiber", phase: "program", owner: "field", text: "Fiber end faces inspected/cleaned; power meter or OTDR results saved", detail: "N/A if no fiber." },
    { id: "sc-file", phase: "program", owner: "field", text: "Test file saved with job # and cable IDs that match the labels" },
    { id: "sc-reports", phase: "closeout", owner: "pm", text: "Certification reports, cable schedule and as-built with outlet IDs in closeout package" },
    { id: "sc-mfr-warranty", phase: "closeout", owner: "pm", text: "Manufacturer warranty registration submitted", detail: "N/A if not applicable." },
  ],
  "Access Control": [
    { id: "ac-doorsched", phase: "roughin", owner: "pm", with: ["field"], hold: true, gate: "installation",
      text: "Door schedule confirmed per opening",
      detail: "Lock type, reader, DPS, REX, power transfer, fail-safe/fail-secure, hardware by whom." },
    { id: "ac-cable", phase: "roughin", owner: "field", text: "Composite/specified cable to each door, labeled with door number" },
    { id: "ac-transfer", phase: "roughin", owner: "field", text: "Power transfer / door loop route coordinated with locksmith; frame prep confirmed" },
    { id: "ac-readerbox", phase: "roughin", owner: "field", text: "Reader backbox at correct (ADA) height; exterior readers on weather-rated mounts" },
    { id: "ac-fa", phase: "roughin", owner: "field", text: "Fire alarm interface cable to FACP pulled; FA vendor contact confirmed", detail: "N/A if no FA tie-in." },
    { id: "ac-panel120", phase: "roughin", owner: "field", text: "Controller location with dedicated 120V confirmed" },
    { id: "ac-existing", phase: "roughin", owner: "field", text: "Retrofit: existing door wiring tested; existing panel ports documented before demo" },
    { id: "ac-readers", phase: "trim", owner: "field", text: "Readers mounted and sealed (exterior)" },
    { id: "ac-locks", phase: "trim", owner: "field", text: "Locks/strikes installed; fail-safe vs. fail-secure matches door schedule and code" },
    { id: "ac-maglock", phase: "trim", owner: "field", hold: true, gate: "punch-list",
      text: "Mag locks: motion REX plus manual release and FA release per code/AHJ", detail: "N/A if no mag locks." },
    { id: "ac-dps-rex", phase: "trim", owner: "field", text: "DPS and REX installed and working" },
    { id: "ac-psu", phase: "trim", owner: "field", text: "Power supply sized by battery calc; batteries dated; outputs fused and labeled by door" },
    { id: "ac-diodes", phase: "trim", owner: "field", text: "Suppression diode/MOV on each lock output" },
    { id: "ac-terms", phase: "trim", owner: "field", text: "Controller terminations neat and labeled by door" },
    { id: "ac-online", phase: "program", owner: "tech", text: "Panels online; firmware current; time zone and NTP correct" },
    { id: "ac-names", phase: "program", owner: "tech", text: "Doors named per customer naming convention" },
    { id: "ac-schedules", phase: "program", owner: "tech", was: ["ac-schedules"], text: "Schedules, holidays and access groups built" },
    { id: "ac-users", phase: "program", owner: "tech", text: "Users/credentials imported; card format and facility code verified with real cards" },
    { id: "ac-doortest", phase: "program", owner: "tech", hold: true, gate: "closeout", was: ["ac-credentials", "ac-egress"],
      text: "Every door tested and logged",
      detail: "Valid card, invalid card, REX, door forced, door held, schedule unlock/lock, free egress." },
    { id: "ac-farelease", phase: "program", owner: "tech", hold: true, gate: "closeout",
      text: "Fire alarm release verified with FA vendor (doors release and reset)", detail: "N/A if no FA tie-in." },
    { id: "ac-integrations", phase: "program", owner: "tech", was: ["ac-gate"],
      text: "Integrations tested (video, intercom unlock, elevator, gate operator)", detail: "Note who witnessed it. N/A if none." },
    { id: "ac-dealer", phase: "program", owner: "tech", text: "Customer admin login created; FWT dealer access retained" },
    { id: "ac-closeout", phase: "closeout", owner: "pm",
      text: "Access closeout: as-built door schedule, signed door test sheet, user export, admin guide, license renewal date" },
  ],
  "Video Surveillance": [
    { id: "vs-locations", phase: "roughin", owner: "pm", with: ["field"], hold: true, gate: "installation", was: ["vs-fov"],
      text: "Camera locations and field of view confirmed with the customer", detail: "Against the design and purpose (identify vs. observe)." },
    { id: "vs-cable", phase: "roughin", owner: "field", text: "Cable to each camera; exterior runs in conduit or outdoor-rated; drip loops" },
    { id: "vs-mounts", phase: "roughin", owner: "field", text: "Mounts confirmed (wall, corner, pole, pendant, junction box)" },
    { id: "vs-seal", phase: "roughin", owner: "field", text: "Exterior penetrations sealed" },
    { id: "vs-poe", phase: "roughin", owner: "tech", with: ["pm"], text: "PoE budget per switch checked against camera draw (heaters, IR, PTZ)" },
    { id: "vs-mounted", phase: "trim", owner: "field", was: ["vs-online"], text: "Cameras mounted, sealed and online to the recorder before leaving each location" },
    { id: "vs-aim", phase: "trim", owner: "field", was: ["vs-aim"], text: "Aimed and focused; lens cleaned; protective film removed" },
    { id: "vs-night", phase: "trim", owner: "field", hold: true, gate: "closeout", was: ["vs-night"],
      text: "Night/IR view checked after dark on exterior and low-light cameras" },
    { id: "vs-recorder", phase: "trim", owner: "field", text: "NVR/server/cloud bridge on UPS; storage matches retention calc" },
    { id: "vs-names", phase: "program", owner: "tech", text: "Cameras named per customer convention (location + view)" },
    { id: "vs-settings", phase: "program", owner: "tech", text: "Resolution, frame rate, compression and recording mode set per spec" },
    { id: "vs-ntp", phase: "program", owner: "tech", text: "NTP/time sync set; timestamps correct on all cameras" },
    { id: "vs-masks", phase: "program", owner: "tech", text: "Privacy masks and motion/analytic zones set" },
    { id: "vs-hardening", phase: "program", owner: "tech", text: "Firmware updated; defaults changed; unused services disabled" },
    { id: "vs-retention", phase: "program", owner: "tech", hold: true, gate: "closeout", was: ["vs-retention", "vs-soak"],
      text: "Retention verified after 24–48 hrs of real recording", detail: "No dropouts; matches what we sold." },
    { id: "vs-remote", phase: "program", owner: "tech", text: "Remote/mobile viewing tested with customer users" },
    { id: "vs-export", phase: "program", owner: "tech", text: "Clip export tested" },
    { id: "vs-closeout", phase: "closeout", owner: "pm",
      text: "Video closeout: camera view book, camera schedule (IP/MAC/serial), retention summary, user list, license renewal date" },
  ],
  "Intrusion Detection": [
    { id: "id-zonelist", phase: "roughin", owner: "pm", with: ["field"], hold: true, gate: "installation",
      text: "Zone list confirmed with customer", detail: "Contacts, motions, glass breaks, panic, environmental." },
    { id: "id-homeruns", phase: "roughin", owner: "field", text: "Home runs labeled with zone number" },
    { id: "id-keypads", phase: "roughin", owner: "field", text: "Keypads at entry/exit routes" },
    { id: "id-panel", phase: "roughin", owner: "field", text: "Panel location with 120V; communicator path confirmed (cell signal / IP drop)" },
    { id: "id-sirens", phase: "roughin", owner: "field", text: "Siren/strobe locations per design" },
    { id: "id-detectors", phase: "trim", owner: "field", text: "Detectors mounted per manufacturer coverage; motions away from HVAC/heat" },
    { id: "id-eol", phase: "trim", owner: "field", text: "EOL resistors at the device, not the panel" },
    { id: "id-tampers", phase: "trim", owner: "field", text: "Tampers connected" },
    { id: "id-wireless", phase: "trim", owner: "field", text: "Wireless devices: signal strength verified at panel", detail: "N/A if hardwired." },
    { id: "id-battery", phase: "trim", owner: "field", text: "Battery installed and dated; standby calc meets requirement" },
    { id: "id-zones", phase: "program", owner: "tech", text: "Zones programmed with name and type (entry/exit, perimeter, interior, 24-hr)" },
    { id: "id-codes", phase: "program", owner: "tech", was: ["id-codes"], text: "User codes entered; installer/master codes changed from default" },
    { id: "id-cs-account", phase: "program", owner: "pm", with: ["tech"], hold: true, gate: "closeout", was: ["id-central"],
      text: "Central station account created; call list and passcodes from customer" },
    { id: "id-ontest", phase: "program", owner: "tech", hold: true, text: "Panel placed on test with central station before testing" },
    { id: "id-walktest", phase: "program", owner: "tech", hold: true, gate: "closeout", was: ["id-zones"],
      text: "Every zone walk-tested and received at central station; signal history saved" },
    { id: "id-troubles", phase: "program", owner: "tech", text: "AC loss, low battery, tamper and comm-fail signals tested" },
    { id: "id-offtest", phase: "program", owner: "tech", hold: true, gate: "closeout", text: "Panel taken OFF test with central station — confirmed" },
    { id: "id-permit", phase: "program", owner: "pm", text: "Alarm registration/permit filed with city where required", detail: "N/A if not required." },
    { id: "id-app", phase: "program", owner: "tech", text: "Customer app/remote access set up and tested" },
    { id: "id-closeout", phase: "closeout", owner: "pm",
      text: "Intrusion closeout: zone list, CS account #, signed monitoring contract, user codes handed over securely, arm/disarm card at keypad" },
  ],
  "Network Infrastructure": [
    { id: "ni-design", phase: "roughin", owner: "des", with: ["pm"], hold: true, gate: "installation",
      text: "Network design approved: IP scheme, VLANs, DHCP/static, ISP handoff, firewall needs" },
    { id: "ni-rack", phase: "roughin", owner: "field", text: "Rack/cabinet installed, anchored, bonded, ventilated" },
    { id: "ni-ups", phase: "roughin", owner: "field", was: ["ni-ups"], text: "UPS sized for load and runtime; PDU installed" },
    { id: "ni-equipment", phase: "roughin", owner: "field", text: "Switches, gateway/firewall and controllers installed and labeled" },
    { id: "ni-aps", phase: "roughin", owner: "field", text: "Access points mounted per design / predictive survey", detail: "N/A if no wireless." },
    { id: "ni-firmware", phase: "program", owner: "tech", text: "Firmware updated" },
    { id: "ni-switch", phase: "program", owner: "tech", was: ["ni-config"], text: "Switch config: VLANs, port assignments, PoE, port descriptions" },
    { id: "ni-gateway", phase: "program", owner: "tech", text: "Gateway/firewall: WAN, VPN, only required port forwards, admin access restricted" },
    { id: "ni-ssids", phase: "program", owner: "tech", text: "Wi-Fi SSIDs and security (WPA2/WPA3); guest isolation", detail: "N/A if no wireless." },
    { id: "ni-defaults", phase: "program", owner: "tech", text: "Defaults changed; credentials in vault; MFA on cloud controller" },
    { id: "ni-patch", phase: "program", owner: "field", text: "Patch cords color-coded and ports labeled per scheme" },
    { id: "ni-adopted", phase: "program", owner: "tech", text: "All devices adopted and online in controller/cloud" },
    { id: "ni-speed", phase: "program", owner: "tech", text: "Speed test at ISP handoff and at clients" },
    { id: "ni-wifi", phase: "program", owner: "tech", hold: true, gate: "closeout", was: ["ni-wireless"],
      text: "Wi-Fi coverage validated by walk test under real load", detail: "N/A if no wireless." },
    { id: "ni-failover", phase: "program", owner: "tech", text: "UPS failover / graceful shutdown tested" },
    { id: "ni-backup", phase: "program", owner: "tech", hold: true, gate: "closeout", text: "Config backup saved to job Docs" },
    { id: "ni-alerts", phase: "program", owner: "tech", text: "Alerts/monitoring set to FWT and customer" },
    { id: "ni-closeout", phase: "closeout", owner: "pm", was: ["ni-creds"],
      text: "Network closeout: diagram, IP/VLAN table, port map, credentials handed over securely, ISP info, renewal dates" },
  ],
  "Video Intercom": [
    { id: "vi-location", phase: "roughin", owner: "pm", with: ["field"], hold: true, gate: "installation",
      text: "Mount location and height confirmed (ADA); lighting and weather exposure checked" },
    { id: "vi-network", phase: "roughin", owner: "field", text: "Network path confirmed (PoE / cellular / data); cell signal checked if cellular" },
    { id: "vi-relay", phase: "roughin", owner: "field", text: "Lock relay wiring to door, or gate operator interface coordinated with gate vendor" },
    { id: "vi-power", phase: "roughin", owner: "field", text: "120V where required", detail: "N/A if PoE-powered." },
    { id: "vi-mount", phase: "trim", owner: "field", text: "Unit mounted, sealed, tamper-proof hardware" },
    { id: "vi-release", phase: "trim", owner: "field", text: "Door release wired and tested (direct relay or through access control)" },
    { id: "vi-directory", phase: "program", owner: "pm", hold: true, gate: "closeout", text: "Tenant/resident directory received from customer and loaded" },
    { id: "vi-routing", phase: "program", owner: "tech", text: "Call routing set: app, phone fallback, after-hours behavior" },
    { id: "vi-invites", phase: "program", owner: "tech", text: "Resident/tenant app invites sent" },
    { id: "vi-codes", phase: "program", owner: "tech", text: "Delivery codes / virtual keys set up", detail: "N/A if not used." },
    { id: "vi-e2e", phase: "program", owner: "tech", hold: true, gate: "closeout",
      text: "End-to-end test: call from unit → answer on app → door unlocks; day and night video" },
    { id: "vi-train", phase: "program", owner: "pm", text: "Property manager admin trained" },
    { id: "vi-closeout", phase: "closeout", owner: "pm", text: "Intercom closeout: account ownership and subscription confirmed, directory export, admin guide" },
  ],
};

/* ── what the app can check itself ────────────────────────────── */
export function autoChecks(project, { schedule } = {}) {
  const p = project || {};
  const si = p.siteInfo || {};
  const scheduled = Object.values(schedule || {}).some(day => Object.values(day || {}).some(v =>
    v === p.id || (Array.isArray(v) && v.some(e => e && e.type === "project" && e.id === p.id))));
  const scope = String(p.scopeNotes || "").trim().length >= 40;
  const docs = (p.documents || []).some(d => d && (d.fileUrl || d.url));
  const contact = !!(String(p.contactName || "").trim() || (p.contacts || []).some(c => c && c.name));
  const siteinfo = !!(si.gateCode || si.lockbox || si.siteContact || si.parking || si.idf || si.notes);
  return {
    scope, docs, contact, siteinfo, scheduled,
    scopedocs: scope && docs,
    siteaccess: siteinfo && contact,
    hours: Object.values(p.laborHours || {}).some(v => parseFloat(v && v.bid) > 0),
    warranty: !!p.movedToWarranty,
    po: !!String(p.poNumber || "").trim() || (p.documents || []).some(d => d && String(d.type || "").toLowerCase() === "contract"),
    permit: !!String(p.permitNumber || "").trim(),
  };
}

/** The job's full item list (standard + its systems + its own items). */
export function checklistItems(project) {
  const systems = (project && project.projectTypes) || [];
  const sys = systems.flatMap(s => (SYSTEM_ITEMS[s] || []).map(i => ({ ...i, system: s })));
  const custom = Object.entries((project && project.checklist && project.checklist.custom) || {})
    .filter(([, c]) => c && c.text)
    .map(([id, c]) => {
      const ph = OLD_PHASE[c.phase] || c.phase;
      return { id, phase: CHECK_PHASES.some(x => x.id === ph) ? ph : "turnover", owner: OWNERS[c.owner] ? c.owner : "pm",
        text: c.text, detail: c.detail || "", hold: !!c.hold, custom: true, by: c.by, at: c.at };
    });
  return [...STANDARD_ITEMS, ...sys, ...custom];
}

/** Each item with its state: done (by a person or the app), n/a, open.
 *  A Rev 1 tick (`was`) counts until the item is ticked or noted under its new id. */
export function checklistState(project, opts = {}) {
  const cl = (project && project.checklist) || {};
  const items = cl.items || {}, naMap = cl.na || {};
  const auto = autoChecks(project, opts);
  return checklistItems(project).map(i => {
    const olds = i.was || [];
    const rec = items[i.id] || olds.map(o => items[o]).find(r => r && (r.done || r.note)) || null;
    const na = !!naMap[i.id] || olds.some(o => naMap[o]);
    const autoDone = i.auto ? !!auto[i.auto] : false;
    return { ...i, rec, na, autoDone, done: !na && (autoDone || !!(rec && rec.done)) };
  });
}

/** Progress by phase and overall; n/a items don't count. */
export function checklistProgress(states) {
  const by = {};
  CHECK_PHASES.forEach(ph => { by[ph.id] = { total: 0, done: 0, holdsOpen: 0 }; });
  let total = 0, done = 0;
  for (const s of states) {
    if (s.na) continue;
    const b = by[s.phase] || (by[s.phase] = { total: 0, done: 0, holdsOpen: 0 });
    b.total++; total++;
    if (s.done) { b.done++; done++; } else if (s.hold) b.holdsOpen++;
  }
  return { by, total, done, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** Everyone who owns an item (owner + with). */
export const ownersOf = item => [item.owner, ...(item.with || [])];

/** Items each role sees under "Mine": crew roles see foreman + tech items. Admins see everything. */
export function isMine(item, jobRole) {
  if (jobRole === "admin") return true;
  return ownersOf(item).some(o => CREW.has(o));
}

/** Open holds that block entering a board phase. `phases` = board phases in order. */
export function holdsBlocking(project, targetPhaseId, phases, opts = {}) {
  const order = (phases || []).map(p => p.id);
  const to = order.indexOf(targetPhaseId);
  if (to < 0) return [];
  return checklistState(project, opts).filter(s => {
    if (!s.hold || s.done || s.na || !s.gate) return false;
    const g = order.indexOf(s.gate);
    return g >= 0 && to >= g;
  });
}
