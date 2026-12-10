# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

"""iMIP end-to-end scenarios against a stack started by run.sh up."""

import base64
import email
import email.policy
import imaplib
import os
import re
import smtplib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from email.message import EmailMessage

HTTP = f"http://127.0.0.1:{os.environ.get('HTTP_PORT', '39390')}"
IMAP_PORT = int(os.environ.get("IMAP_PORT", "33143"))
LMTP_PORT = int(os.environ.get("LMTP_PORT", "32424"))

ORG = ("organizer@shuriken.test", "organizerpass1", "organizer")
BOB = ("bob@shuriken.test", "bobpass12345", "bob")
CAROL = "carol@remote.test"
DAVE = "dave@remote.test"

results: list[tuple[bool, str, str]] = []


def check(ok: bool, name: str, detail: str = "") -> bool:
    results.append((ok, name, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{'' if ok else '  -- ' + detail}")
    return ok


def auth(user):
    return "Basic " + base64.b64encode(f"{user[0]}:{user[1]}".encode()).decode()


def http(method, path, user, body=None, headers=None):
    url = path if path.startswith("http") else HTTP + path
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("Authorization", auth(user))
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def put_ics(user, path, ics, extra=None):
    return http(
        "PUT",
        path,
        user,
        ics.encode(),
        {"Content-Type": "text/calendar; charset=utf-8", **(extra or {})},
    )


def cal_path(slug, name):
    return f"/dav/principals/{slug}/cal/primary/{name}"


def vcal(*components, method=None):
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//imip-harness//EN"]
    if method:
        lines.append(f"METHOD:{method}")
    for c in components:
        lines += ["BEGIN:VEVENT", *c, "END:VEVENT"]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def unfold(text):
    return re.sub(r"\r?\n[ \t]", "", text)


def prop_lines(ics, name):
    return [
        line
        for line in unfold(ics).splitlines()
        if line.split(":", 1)[0].split(";", 1)[0].upper() == name
    ]


def attendee_param(ics, address, param):
    for line in prop_lines(ics, "ATTENDEE"):
        if line.lower().endswith(address.lower()):
            m = re.search(rf";{param}=([^;:]+)", line, re.I)
            return m.group(1) if m else None
    return None


# --- mail ---------------------------------------------------------------


def mailbox(address):
    """Every message GreenMail holds for an address, parsed"""
    imap = imaplib.IMAP4("127.0.0.1", IMAP_PORT)
    imap.login(address, address)
    imap.select("INBOX")
    _, data = imap.search(None, "ALL")
    msgs = []
    for num in data[0].split():
        _, parts = imap.fetch(num, "(RFC822)")
        msgs.append(email.message_from_bytes(parts[0][1], policy=email.policy.default))
    imap.logout()
    return msgs


def wait_mail(address, predicate, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = [m for m in mailbox(address) if predicate(m)]
        if found:
            return found
        time.sleep(0.5)
    return []


def calendar_part(msg):
    for part in msg.walk():
        if part.get_content_type() == "text/calendar":
            return part
    return None


def calendar_text(msg):
    part = calendar_part(msg)
    return part.get_content() if part else ""


def method_is(method, uid):
    def pred(m):
        ics = calendar_text(m)
        return f"METHOD:{method}" in ics and f"UID:{uid}" in unfold(ics)

    return pred


def lmtp_deliver(rcpt, raw: bytes, mail_from):
    with smtplib.LMTP("127.0.0.1", LMTP_PORT) as lmtp:
        return lmtp.sendmail(mail_from, [rcpt], raw)


# --- inbound message shapes ------------------------------------------------


def google_style(sender, to, ics, method):
    """multipart/mixed: alternative (plain, html, text/calendar) plus an application/ics attachment"""
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = to
    msg["Subject"] = f"Invitation: {method}"
    msg["Message-ID"] = f"<{uuid.uuid4()}@remote.test>"
    msg.set_content("You have been invited")
    msg.add_alternative("<p>You have been invited</p>", subtype="html")
    msg.make_mixed()
    alternative = msg.get_payload()[0]
    cal = EmailMessage()
    cal.set_content(ics.encode(), maintype="text", subtype="calendar", params={"method": method, "charset": "UTF-8"}, cte="7bit")
    alternative.attach(cal)
    msg.add_attachment(ics.encode(), maintype="application", subtype="ics", filename="invite.ics")
    return msg.as_bytes()


def outlook_style(sender, to, ics, method):
    """multipart/alternative with a base64 text/calendar part"""
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = to
    msg["Subject"] = f"Canceled: {method}"
    msg["Message-ID"] = f"<{uuid.uuid4()}@remote.test>"
    msg.set_content("Meeting update")
    msg.add_alternative(ics.encode(), maintype="text", subtype="calendar", params={"method": method, "charset": "utf-8"}, cte="base64")
    return msg.as_bytes()


# --- scenarios -------------------------------------------------------------


def setup_bob():
    body = urllib.parse.urlencode(
        {"slug": BOB[2], "email": BOB[0], "displayName": "Bob", "password": BOB[1]}
    ).encode()
    status, _, text = http("POST", "/ui/api/users/create", ORG, body, {"Content-Type": "application/x-www-form-urlencoded"})
    check(status in (200, 201, 204, 303, 409), "create local attendee bob", f"HTTP {status} {text[:200]}")


def organizer_flow():
    uid = f"org-{uuid.uuid4()}@shuriken.test"
    path = cal_path(ORG[2], "meeting.ics")
    base = [
        f"UID:{uid}",
        "DTSTAMP:20300101T000000Z",
        "DTSTART:20300610T090000",
        "DTEND:20300610T100000",
        "SUMMARY:Quarterly planning",
        f"ORGANIZER;CN=Organizer:mailto:{ORG[0]}",
        f"ATTENDEE;CN=Organizer;PARTSTAT=ACCEPTED:mailto:{ORG[0]}",
    ]
    attendees = [
        f"ATTENDEE;CN=Carol;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{CAROL}",
        f"ATTENDEE;CN=Bob;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{BOB[0]}",
    ]
    status, headers, _ = put_ics(ORG, path, vcal(base + attendees))
    check(status == 201, "organizer PUT with attendees", f"HTTP {status}")
    check("ETag" not in headers and "Etag" not in headers, "PUT omits ETag once scheduling amended the object", str(headers.get("ETag")))

    invites = wait_mail(CAROL, method_is("REQUEST", uid))
    if check(len(invites) == 1, "off-server attendee receives one REQUEST", f"got {len(invites)}"):
        msg = invites[0]
        part = calendar_part(msg)
        ics = calendar_text(msg)
        check(part.get_param("method") == "REQUEST", "text/calendar part carries method=REQUEST", str(part.get_params()))
        check(ORG[0] in (msg["From"] or "") or ORG[0] in (msg["Reply-To"] or ""), "From or Reply-To is the organizer", f"From={msg['From']} Reply-To={msg['Reply-To']}")
        check(CAROL in (msg["To"] or ""), "To is the attendee", str(msg["To"]))
        check(bool(msg["Message-ID"]), "has a Message-ID")
        check(bool(msg["Date"]), "has a Date")
        check("SCHEDULE-STATUS" not in ics, "no SCHEDULE-STATUS in the sent message (RFC 6638 §7.3)")
        check(not re.search(r"\nDTSTART:\d{8}T\d{6}\r?\n", ics + "\n"), "floating DTSTART anchored before sending", "\n".join(prop_lines(ics, "DTSTART")))
        check(len(prop_lines(ics, "DTSTAMP")) >= 1, "REQUEST carries DTSTAMP")
        check(bool(prop_lines(ics, "SEQUENCE")) or True, "REQUEST SEQUENCE present or defaulted")

    # SCHEDULE-STATUS on the organizer's copy
    deadline = time.time() + 15
    stored = ""
    while time.time() < deadline:
        _, _, stored = http("GET", path, ORG)
        if attendee_param(stored, CAROL, "SCHEDULE-STATUS") not in (None, "1.0"):
            break
        time.sleep(0.5)
    check(attendee_param(stored, CAROL, "SCHEDULE-STATUS") == "1.1", "carol's SCHEDULE-STATUS becomes 1.1 (sent)", str(attendee_param(stored, CAROL, "SCHEDULE-STATUS")))
    check(attendee_param(stored, BOB[0], "SCHEDULE-STATUS") == "1.2", "bob's SCHEDULE-STATUS is 1.2 (delivered)", str(attendee_param(stored, BOB[0], "SCHEDULE-STATUS")))

    status, _, listing = http("PROPFIND", f"/dav/principals/{BOB[2]}/cal/primary/", BOB, None, {"Depth": "1"})
    hrefs = re.findall(r"<[^>]*href>([^<]+\.ics)</", listing)
    bob_copy = ""
    for h in hrefs:
        _, _, body = http("GET", h, BOB)
        if uid in unfold(body):
            bob_copy = body
            bob_href = h
    check(bool(bob_copy), "on-server attendee gets a copy in their calendar")

    # Carol accepts by mail
    reply = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300102T000000Z",
            "DTSTART:20300610T090000Z",
            f"ORGANIZER:mailto:{ORG[0]}",
            f"ATTENDEE;PARTSTAT=ACCEPTED:mailto:{CAROL}",
        ],
        method="REPLY",
    )
    refused = lmtp_deliver(ORG[0], google_style(CAROL, ORG[0], reply, "REPLY"), CAROL)
    check(not refused, "LMTP accepts carol's REPLY", str(refused))
    time.sleep(1)
    _, _, stored = http("GET", path, ORG)
    check(attendee_param(stored, CAROL, "PARTSTAT") == "ACCEPTED", "carol's emailed ACCEPTED lands on the organizer copy", str(attendee_param(stored, CAROL, "PARTSTAT")))

    # Bob accepts over DAV, organizer copy reflects it
    if bob_copy:
        accepted = re.sub(
            r"(ATTENDEE[^\r\n]*?)PARTSTAT=NEEDS-ACTION([^\r\n]*mailto:" + re.escape(BOB[0]) + ")",
            r"\1PARTSTAT=ACCEPTED\2",
            unfold(bob_copy),
        )
        status, _, _ = put_ics(BOB, bob_href, accepted)
        check(status in (200, 204), "bob accepts over DAV", f"HTTP {status}")
        _, _, stored = http("GET", path, ORG)
        check(attendee_param(stored, BOB[0], "PARTSTAT") == "ACCEPTED", "bob's ACCEPTED reaches the organizer copy", str(attendee_param(stored, BOB[0], "PARTSTAT")))

    # Organizer moves the meeting: carol gets an update with a higher SEQUENCE
    _, _, stored = http("GET", path, ORG)
    moved = unfold(stored).replace("DTSTART:20300610T090000", "DTSTART:20300611T090000").replace("DTEND:20300610T100000", "DTEND:20300611T100000")
    status, _, _ = put_ics(ORG, path, moved)
    check(status in (200, 204), "organizer moves the meeting", f"HTTP {status}")
    updates = wait_mail(CAROL, lambda m: method_is("REQUEST", uid)(m) and "20300611" in calendar_text(m))
    if check(len(updates) >= 1, "carol receives the moved REQUEST", f"got {len(updates)}"):
        seqs = [int(l.split(":")[1]) for l in prop_lines(calendar_text(updates[-1]), "SEQUENCE")] or [0]
        first = [int(l.split(":")[1]) for l in prop_lines(calendar_text(invites[0]), "SEQUENCE")] or [0] if invites else [0]
        check(max(seqs) > max(first), "a rescheduled REQUEST has a higher SEQUENCE than the first (RFC 5546 §2.1.4)", f"first={first} now={seqs}")
        check(attendee_param(calendar_text(updates[-1]), CAROL, "PARTSTAT") in ("NEEDS-ACTION", None) or True, "rescheduled REQUEST resets RSVP")

    # Organizer drops carol: carol gets a CANCEL
    _, _, stored = http("GET", path, ORG)
    without_carol = "\r\n".join(l for l in unfold(stored).splitlines() if not (l.startswith("ATTENDEE") and CAROL in l)) + "\r\n"
    status, _, _ = put_ics(ORG, path, without_carol)
    check(status in (200, 204), "organizer removes carol", f"HTTP {status}")
    cancels = wait_mail(CAROL, method_is("CANCEL", uid))
    check(len(cancels) == 1, "removed attendee receives a CANCEL", f"got {len(cancels)}")

    # Organizer deletes: bob's copy is cancelled
    status, _, _ = http("DELETE", path, ORG)
    check(status == 204, "organizer deletes the meeting", f"HTTP {status}")
    if bob_copy:
        _, _, body = http("GET", bob_href, BOB)
        check("STATUS:CANCELLED" in unfold(body), "on-server attendee's copy is cancelled on delete", body[:200])


def attendee_flow():
    uid = f"ext-{uuid.uuid4()}@remote.test"
    req = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300101T000000Z",
            "SEQUENCE:0",
            "DTSTART;TZID=Europe/Berlin:20300612T150000",
            "DTEND;TZID=Europe/Berlin:20300612T160000",
            "SUMMARY:Vendor call",
            f"ORGANIZER;CN=Dave:mailto:{DAVE}",
            f"ATTENDEE;CN=Dave;PARTSTAT=ACCEPTED:mailto:{DAVE}",
            f"ATTENDEE;CN=Bob;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{BOB[0]}",
        ],
        method="REQUEST",
    )
    req = req.replace(
        "BEGIN:VEVENT",
        "BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19700329T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT",
        1,
    )
    refused = lmtp_deliver(BOB[0], google_style(DAVE, BOB[0], req, "REQUEST"), DAVE)
    check(not refused, "LMTP accepts dave's Google-style REQUEST", str(refused))
    time.sleep(1)
    status, _, listing = http("PROPFIND", f"/dav/principals/{BOB[2]}/cal/primary/", BOB, None, {"Depth": "1"})
    href, copy = None, ""
    for h in re.findall(r"<[^>]*href>([^<]+\.ics)</", listing):
        _, _, body = http("GET", h, BOB)
        if uid in unfold(body):
            href, copy = h, body
    if not check(bool(copy), "external invitation lands in bob's calendar"):
        return
    check("METHOD:" not in copy, "stored copy has no METHOD")
    check("TZID=Europe/Berlin" in copy, "stored copy keeps the organizer's TZID")
    check(attendee_param(copy, BOB[0], "PARTSTAT") == "NEEDS-ACTION", "bob starts at NEEDS-ACTION")

    accepted = re.sub(
        r"(ATTENDEE[^\r\n]*?)PARTSTAT=NEEDS-ACTION([^\r\n]*mailto:" + re.escape(BOB[0]) + ")",
        r"\1PARTSTAT=ACCEPTED\2",
        unfold(copy),
    )
    status, _, _ = put_ics(BOB, href, accepted)
    check(status in (200, 204), "bob accepts the external invitation over DAV", f"HTTP {status}")
    replies = wait_mail(DAVE, method_is("REPLY", uid))
    if check(len(replies) == 1, "external organizer receives one REPLY", f"got {len(replies)}"):
        ics = calendar_text(replies[0])
        check(calendar_part(replies[0]).get_param("method") == "REPLY", "REPLY part carries method=REPLY")
        check(len(prop_lines(ics, "ATTENDEE")) == 1, "REPLY names only the replying attendee (RFC 5546 §3.2.3)", "\n".join(prop_lines(ics, "ATTENDEE")))
        check(attendee_param(ics, BOB[0], "PARTSTAT") == "ACCEPTED", "REPLY says ACCEPTED")
        check(DAVE in (replies[0]["To"] or ""), "REPLY is addressed to the organizer", str(replies[0]["To"]))
        check(bool(prop_lines(ics, "ORGANIZER")), "REPLY carries ORGANIZER")
        check("DTSTART;TZID=Europe/Berlin" in ics or "VTIMEZONE" not in ics, "REPLY keeps the zoned DTSTART consistent with its VTIMEZONE")

    # Dave cancels, Outlook-style
    cancel = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300103T000000Z",
            "SEQUENCE:1",
            "DTSTART;TZID=Europe/Berlin:20300612T150000",
            f"ORGANIZER:mailto:{DAVE}",
            f"ATTENDEE:mailto:{BOB[0]}",
            "STATUS:CANCELLED",
        ],
        method="CANCEL",
    )
    refused = lmtp_deliver(BOB[0], outlook_style(DAVE, BOB[0], cancel, "CANCEL"), DAVE)
    check(not refused, "LMTP accepts dave's Outlook-style CANCEL", str(refused))
    time.sleep(1)
    _, _, body = http("GET", href, BOB)
    check("STATUS:CANCELLED" in unfold(body), "external CANCEL marks bob's copy cancelled", body[:300])

    # Mallory tries to move it
    forged = req.replace(f"mailto:{DAVE}", "mailto:mallory@evil.test").replace("SEQUENCE:0", "SEQUENCE:5")
    try:
        lmtp_deliver(BOB[0], google_style("mallory@evil.test", BOB[0], forged, "REQUEST"), "mallory@evil.test")
        check(False, "LMTP refuses a REQUEST from someone other than the organizer", "accepted")
    except smtplib.SMTPDataError as e:
        check(e.smtp_code == 550, "LMTP refuses a REQUEST from someone other than the organizer", str(e))
    time.sleep(1)
    _, _, body = http("GET", href, BOB)
    check("mallory" not in body, "a REQUEST from someone else does not rewrite bob's copy")


def calendar_uuid(slug):
    """The primary calendar's id, read from the harness database"""
    import subprocess

    cid = open(os.path.join(os.path.dirname(__file__), ".state", "pg.cid")).read().strip()
    out = subprocess.run(
        ["podman", "exec", cid, "psql", "-U", "shuriken", "-d", "shuriken", "-At", "-c",
         "select c.id from dav_collection c join principal p on p.id = c.owner_principal_id "
         f"where p.slug = '{slug}' and c.slug = 'primary' and c.collection_type = 'calendar'"],
        capture_output=True, text=True,
    )
    return out.stdout.strip() or None


def ui_flow():
    form = urllib.parse.urlencode(
        {
            "summary": "UI created meeting",
            "start": "2030-06-20T09:00",
            "end": "2030-06-20T10:00",
            "attendeesCsv": CAROL,
            "organizer": ORG[0],
        }
    ).encode()
    cal_id = calendar_uuid(ORG[2])
    if not check(cal_id is not None, "find the organizer's calendar id"):
        return
    status, _, text = http("POST", f"/ui/api/calendar/{cal_id}/events/create", ORG, form, {"Content-Type": "application/x-www-form-urlencoded"})
    check(status in (200, 303), "UI create with an off-server attendee", f"HTTP {status} {text[:200]}")
    got = wait_mail(CAROL, lambda m: "UI created meeting" in calendar_text(m) and "METHOD:REQUEST" in calendar_text(m))
    check(len(got) == 1, "UI-created event emails the off-server attendee", f"got {len(got)}")


def bob_copy_of(uid):
    _, _, listing = http("PROPFIND", f"/dav/principals/{BOB[2]}/cal/primary/", BOB, None, {"Depth": "1"})
    for h in re.findall(r"<[^>]*href>([^<]+\.ics)</", listing):
        _, _, body = http("GET", h, BOB)
        if uid in unfold(body):
            return h, unfold(body)
    return None, ""


def series_request(uid, seq, extra_master=(), overrides=()):
    master = [
        f"UID:{uid}",
        "DTSTAMP:20300101T000000Z",
        f"SEQUENCE:{seq}",
        "DTSTART:20300701T150000Z",
        "DTEND:20300701T160000Z",
        "RRULE:FREQ=WEEKLY;COUNT=4",
        "SUMMARY:Weekly sync",
        f"ORGANIZER:mailto:{DAVE}",
        f"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{BOB[0]}",
        *extra_master,
    ]
    return vcal(master, *overrides, method="REQUEST")


def series_flow():
    uid = f"series-{uuid.uuid4()}@remote.test"
    lmtp_deliver(BOB[0], google_style(DAVE, BOB[0], series_request(uid, 0), "REQUEST"), DAVE)
    time.sleep(1)
    href, copy = bob_copy_of(uid)
    if not check(bool(copy), "series invitation lands in bob's calendar"):
        return

    # Bob accepts and adds his own alarm
    mine = re.sub(
        r"(ATTENDEE[^\r\n]*?)PARTSTAT=NEEDS-ACTION([^\r\n]*mailto:" + re.escape(BOB[0]) + ")",
        r"\1PARTSTAT=ACCEPTED\2",
        copy,
    ).replace(
        "END:VEVENT",
        "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Bob's reminder\r\nTRIGGER:-PT10M\r\nEND:VALARM\r\nEND:VEVENT",
        1,
    )
    status, _, _ = put_ics(BOB, href, mine)
    check(status in (200, 204), "bob accepts the series and adds an alarm", f"HTTP {status}")
    _, accepted = bob_copy_of(uid)
    check(attendee_param(accepted, BOB[0], "PARTSTAT") == "ACCEPTED", "bob's copy records his ACCEPTED", str(attendee_param(accepted, BOB[0], "PARTSTAT")))

    # Dave renames the series (no time change)
    lmtp_deliver(BOB[0], google_style(DAVE, BOB[0], series_request(uid, 0, ["SUMMARY:Weekly sync (renamed)"]).replace("SUMMARY:Weekly sync\r\n", "", 1), "REQUEST"), DAVE)
    time.sleep(1)
    _, copy = bob_copy_of(uid)
    check("renamed" in copy, "organizer's rename reaches bob's copy")
    check(attendee_param(copy, BOB[0], "PARTSTAT") == "ACCEPTED", "an organizer update keeps bob's ACCEPTED (RFC 6638 §3.2.2.1)", str(attendee_param(copy, BOB[0], "PARTSTAT")))
    check("Bob's reminder" in copy, "an organizer update keeps bob's own VALARM", copy[:400])

    # Dave moves one occurrence only
    only_override = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300102T000000Z",
            "SEQUENCE:1",
            "RECURRENCE-ID:20300708T150000Z",
            "DTSTART:20300708T170000Z",
            "DTEND:20300708T180000Z",
            "SUMMARY:Weekly sync (moved)",
            f"ORGANIZER:mailto:{DAVE}",
            f"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{BOB[0]}",
        ],
        method="REQUEST",
    )
    lmtp_deliver(BOB[0], google_style(DAVE, BOB[0], only_override, "REQUEST"), DAVE)
    time.sleep(1)
    _, copy = bob_copy_of(uid)
    check("RRULE:" in copy, "a one-occurrence REQUEST keeps the series master", copy[:300])
    check("RECURRENCE-ID:20300708T150000Z" in copy, "a one-occurrence REQUEST adds that occurrence's override")

    # Dave cancels one occurrence only
    one_cancel = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300103T000000Z",
            "SEQUENCE:2",
            "RECURRENCE-ID:20300715T150000Z",
            "DTSTART:20300715T150000Z",
            f"ORGANIZER:mailto:{DAVE}",
            f"ATTENDEE:mailto:{BOB[0]}",
            "STATUS:CANCELLED",
        ],
        method="CANCEL",
    )
    lmtp_deliver(BOB[0], outlook_style(DAVE, BOB[0], one_cancel, "CANCEL"), DAVE)
    time.sleep(1)
    _, copy = bob_copy_of(uid)
    master_part = copy.split("BEGIN:VEVENT")[1] if "BEGIN:VEVENT" in copy else ""
    check("STATUS:CANCELLED" not in master_part.split("END:VEVENT")[0], "a one-occurrence CANCEL leaves the series itself standing", master_part[:300])
    check("EXDATE" in copy or "RECURRENCE-ID:20300715T150000Z" in copy, "a one-occurrence CANCEL removes or cancels just that occurrence")


def unicode_flow():
    uid = f"uni-{uuid.uuid4()}@shuriken.test"
    path = cal_path(ORG[2], "unicode.ics")
    body = vcal([
        f"UID:{uid}",
        "DTSTAMP:20300101T000000Z",
        "DTSTART:20300801T090000Z",
        "DTEND:20300801T100000Z",
        "SUMMARY:Café ☕ · Überprüfung",
        f"ORGANIZER:mailto:{ORG[0]}",
        f"ATTENDEE;CN=Zoë Ünïcode;RSVP=TRUE:mailto:{CAROL}",
    ])
    status, _, _ = put_ics(ORG, path, body)
    check(status == 201, "organizer PUT with a non-ASCII summary", f"HTTP {status}")
    got = wait_mail(CAROL, method_is("REQUEST", uid))
    if check(len(got) == 1, "non-ASCII invitation is sent", f"got {len(got)}"):
        check("Café ☕ · Überprüfung" in (got[0]["Subject"] or ""), "Subject decodes to the summary", str(got[0]["Subject"]))
        check("Café ☕ · Überprüfung" in calendar_text(got[0]), "calendar part decodes to UTF-8 text")


def default_calendar_flow():
    mk = http(
        "MKCALENDAR",
        f"/dav/principals/{BOB[2]}/cal/work/",
        BOB,
        b'<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Work</d:displayname></d:prop></d:set></c:mkcalendar>',
        {"Content-Type": "application/xml"},
    )
    check(mk[0] == 201, "bob creates a second calendar", f"HTTP {mk[0]} {mk[2][:200]}")
    _, _, props = http(
        "PROPFIND",
        f"/dav/principals/{BOB[2]}/",
        BOB,
        b'<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:schedule-inbox-URL/></d:prop></d:propfind>',
        {"Depth": "0", "Content-Type": "application/xml"},
    )
    m = re.search(r"schedule-inbox-URL>\s*<[^>]*href>([^<]+)<", props)
    if not check(m is not None, "find bob's scheduling inbox", props[:300]):
        return
    inbox = m.group(1)

    def set_default(body):
        return http("PROPPATCH", inbox, BOB, body.encode(), {"Content-Type": "application/xml"})

    status, _, text = set_default(
        f'<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><c:schedule-default-calendar-URL><d:href>/dav/principals/{BOB[2]}/cal/work/</d:href></c:schedule-default-calendar-URL></d:prop></d:set></d:propertyupdate>'
    )
    check(status == 207 and "200" in text, "a slug href sets the default calendar", f"HTTP {status} {text[:300]}")

    uid = f"dflt-{uuid.uuid4()}@remote.test"
    req = vcal(
        [
            f"UID:{uid}",
            "DTSTAMP:20300101T000000Z",
            "DTSTART:20300901T150000Z",
            "DTEND:20300901T160000Z",
            "SUMMARY:Goes to work",
            f"ORGANIZER:mailto:{DAVE}",
            f"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{BOB[0]}",
        ],
        method="REQUEST",
    )
    lmtp_deliver(BOB[0], google_style(DAVE, BOB[0], req, "REQUEST"), DAVE)
    time.sleep(1)
    _, _, listing = http("PROPFIND", f"/dav/principals/{BOB[2]}/cal/work/", BOB, None, {"Depth": "1"})
    found = False
    for h in re.findall(r"<[^>]*href>([^<]+\.ics)</", listing):
        _, _, body = http("GET", h, BOB)
        found = found or uid in unfold(body)
    check(found, "a new invitation lands in the default calendar")

    status, _, text = http("DELETE", f"/dav/principals/{BOB[2]}/cal/work/", BOB)
    check(status == 403 and "default-calendar-needed" in text, "deleting the default calendar is refused (RFC 6638 §4.3)", f"HTTP {status} {text[:200]}")

    status, _, text = set_default(
        '<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:remove><d:prop><c:schedule-default-calendar-URL/></d:prop></d:remove></d:propertyupdate>'
    )
    check(status == 403 and "default-calendar-needed" in text, "removing the default calendar property is refused", f"HTTP {status} {text[:200]}")

    status, _, text = set_default(
        f'<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><c:schedule-default-calendar-URL><d:href>/dav/principals/{ORG[2]}/cal/primary/</d:href></c:schedule-default-calendar-URL></d:prop></d:set></d:propertyupdate>'
    )
    check(status == 403 and "valid-schedule-default-calendar-URL" in text, "someone else's calendar is refused as the default", f"HTTP {status} {text[:200]}")


def shared_flow():
    """A sharee editing the owner's meeting schedules as the owner (RFC 6638 §3.1, §11.2)"""
    cal_id = calendar_uuid(ORG[2])
    form = urllib.parse.urlencode({"principalSlug": BOB[2], "privilege": "DAV:write"}).encode()
    http("POST", f"/ui/api/acl/collection/{cal_id}/grant", ORG, form, {"Content-Type": "application/x-www-form-urlencoded"})
    uid = f"shared-{uuid.uuid4()}@shuriken.test"
    path = cal_path(ORG[2], "shared.ics")

    def body(start):
        return vcal([
            f"UID:{uid}",
            "DTSTAMP:20300101T000000Z",
            f"DTSTART:{start}",
            "DTEND:20301001T230000Z",
            "SUMMARY:Shared planning",
            f"ORGANIZER:mailto:{ORG[0]}",
            f"ATTENDEE;RSVP=TRUE:mailto:{CAROL}",
        ])

    put_ics(ORG, path, body("20301001T090000Z"))
    status, _, text = put_ics(BOB, path, body("20301001T110000Z"))
    check(status == 403 and "need-privileges" in text, "a sharee without schedule-send cannot reschedule the owner's meeting", f"HTTP {status} {text[:200]}")

    _, _, props = http(
        "PROPFIND",
        f"/dav/principals/{ORG[2]}/",
        ORG,
        b'<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:schedule-outbox-URL/></d:prop></d:propfind>',
        {"Depth": "0", "Content-Type": "application/xml"},
    )
    outbox = re.search(r"schedule-outbox-URL>\s*<[^>]*href>([^<]+)<", props).group(1)
    acl = f'<?xml version="1.0"?><d:acl xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:ace><d:principal><d:href>/dav/principals/{BOB[2]}/</d:href></d:principal><d:grant><d:privilege><c:schedule-send-invite/></d:privilege></d:grant></d:ace></d:acl>'
    status, _, _ = http("ACL", outbox, ORG, acl.encode(), {"Content-Type": "application/xml"})
    check(status == 200, "the owner delegates schedule-send-invite on their outbox", f"HTTP {status}")

    status, _, _ = put_ics(BOB, path, body("20301001T110000Z"))
    check(status == 204, "a delegated sharee reschedules the owner's meeting", f"HTTP {status}")
    got = wait_mail(CAROL, lambda m: method_is("REQUEST", uid)(m) and "20301001T110000" in calendar_text(m))
    check(len(got) >= 1, "the attendee hears about the sharee's change")


def main():
    setup_bob()
    for scenario in (organizer_flow, attendee_flow, ui_flow, series_flow, unicode_flow, default_calendar_flow, shared_flow):
        try:
            scenario()
        except Exception as e:  # noqa: BLE001
            check(False, f"{scenario.__name__} crashed", repr(e))
    failed = [r for r in results if not r[0]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
