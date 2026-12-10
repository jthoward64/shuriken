# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

"""A DAV client's view of shuriken behind OpenCloud's proxy (run.sh up first)."""

import base64
import concurrent.futures
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid

OC = f"http://127.0.0.1:{os.environ.get('OC_PORT', '39200')}"
DIRECT = f"http://127.0.0.1:{os.environ.get('HTTP_PORT', '39391')}"
ADMIN = ("admin", "admin")
MARIE = ("marie", "Rad1um-Polonium!")

results: list[tuple[bool, str, str]] = []


def check(ok, name, detail=""):
    results.append((ok, name, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{'' if ok else '  -- ' + detail}")
    return ok


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def http(method, url, user=None, body=None, headers=None, follow=True):
    req = urllib.request.Request(url if url.startswith("http") else OC + url, data=body, method=method)
    if user:
        req.add_header("Authorization", "Basic " + base64.b64encode(f"{user[0]}:{user[1]}".encode()).decode())
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(req) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def propfind(url, user, props, depth="0"):
    body = f'<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop>{props}</d:prop></d:propfind>'
    return http("PROPFIND", url, user, body.encode(), {"Depth": depth, "Content-Type": "application/xml"})


def href_in(xml, prop):
    m = re.search(rf"{prop}>\s*<[^>]*href>([^<]+)<", xml)
    return m.group(1) if m else None


def path_of(href):
    return re.sub(r"^https?://[^/]+", "", href)


def event(uid, summary="Lab meeting"):
    return (
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//oc-harness//EN\r\nBEGIN:VEVENT\r\n"
        f"UID:{uid}\r\nDTSTAMP:20300101T000000Z\r\nDTSTART:20301102T090000Z\r\n"
        f"DTEND:20301102T100000Z\r\nSUMMARY:{summary}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    )


def create_marie():
    body = json.dumps(
        {
            "onPremisesSamAccountName": MARIE[0],
            "displayName": "Marie Curie",
            "mail": "marie@example.org",
            "passwordProfile": {"password": MARIE[1]},
            "accountEnabled": True,
        }
    ).encode()
    status, _, text = http("POST", "/graph/v1.0/users", ADMIN, body, {"Content-Type": "application/json"})
    check(status in (200, 201, 409), "create a second OpenCloud user", f"HTTP {status} {text[:200]}")


def discovery(user):
    status, headers, _ = http("GET", "/.well-known/caldav", user, follow=False)
    location = headers.get("Location", "")
    check(status in (301, 302, 307, 308) and location.rstrip("/").endswith("/caldav"), "well-known caldav redirects under /caldav", f"{status} {location}")
    status, headers, _ = http("GET", "/.well-known/carddav", user, follow=False)
    check(headers.get("Location", "").rstrip("/").endswith("/carddav"), "well-known carddav redirects under /carddav", headers.get("Location", ""))

    status, _, xml = propfind("/caldav/", user, "<d:current-user-principal/>")
    principal = href_in(xml, "current-user-principal")
    if not check(status == 207 and principal is not None and "/caldav/" in principal, "current-user-principal resolves under /caldav", xml[:300]):
        return None
    _, _, xml = propfind(path_of(principal), user, "<c:calendar-home-set/><a:addressbook-home-set/>")
    cal_home = href_in(xml, "calendar-home-set")
    card_home = href_in(xml, "addressbook-home-set")
    check(cal_home is not None and "/caldav/" in cal_home, "calendar-home-set is under /caldav", str(cal_home))
    check(card_home is not None, "addressbook-home-set is advertised", str(card_home))
    return path_of(principal), path_of(cal_home), card_home and path_of(card_home)


def calendars(user, cal_home):
    _, _, xml = propfind(cal_home, user, "<d:resourcetype/>", "1")
    return [path_of(h) for h in re.findall(r"<[^>]*href>([^<]+/)</", xml) if path_of(h).rstrip("/") != cal_home.rstrip("/")]


def calendar_flow(user, cal_home):
    cals = calendars(user, cal_home)
    if not check(len(cals) >= 1, "a first-time user already has a calendar", str(cals)):
        return None
    cal = next((c for c in cals if "inbox" not in c and "outbox" not in c), cals[0])
    uid = f"oc-{uuid.uuid4()}"
    url = f"{cal}{uid}.ics"
    status, headers, _ = http("PUT", url, user, event(uid).encode(), {"Content-Type": "text/calendar"})
    check(status == 201, "PUT an event through the proxy", f"HTTP {status}")
    status, headers, body = http("GET", url, user)
    check(status == 200 and uid in body, "GET it back", f"HTTP {status}")
    etag = headers.get("ETag") or headers.get("Etag")

    report = '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>'
    status, _, xml = http("REPORT", cal, user, report.encode(), {"Depth": "1", "Content-Type": "application/xml"})
    hrefs = [path_of(h) for h in re.findall(r"<[^>]*href>([^<]+)</", xml)]
    check(status == 207 and url in hrefs, "calendar-query hrefs are under /caldav", str(hrefs)[:300])

    sync = '<?xml version="1.0"?><d:sync-collection xmlns:d="DAV:"><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>'
    status, _, xml = http("REPORT", cal, user, sync.encode(), {"Content-Type": "application/xml"})
    check(status == 207 and f"{uid}.ics" in xml and "/caldav/" in xml, "sync-collection works through the proxy", xml[:300])

    status, _, _ = http("PUT", url, user, event(uid, "Lab meeting (moved)").encode(), {"Content-Type": "text/calendar", "If-Match": etag or "*"})
    check(status == 204, "conditional update with the ETag from GET", f"HTTP {status}")

    new_cal = f"{cal_home}harness-{uuid.uuid4().hex[:8]}/"
    status, _, _ = http("MKCALENDAR", new_cal, user)
    check(status == 201, "MKCALENDAR under /caldav", f"HTTP {status}")
    moved = f"{new_cal}{uid}.ics"
    status, _, _ = http("MOVE", url, user, None, {"Destination": OC + moved})
    check(status in (201, 204), "MOVE with a /caldav Destination", f"HTTP {status}")
    status, _, _ = http("GET", moved, user)
    check(status == 200, "the moved event is at its new /caldav URL", f"HTTP {status}")
    status, _, _ = http("DELETE", moved, user)
    check(status == 204, "DELETE through the proxy", f"HTTP {status}")
    return cal


def contacts_flow(user, card_home):
    if card_home is None:
        return
    card_home = card_home.replace("/caldav/", "/carddav/", 1)
    _, _, xml = propfind(card_home, user, "<d:resourcetype/>", "1")
    books = [path_of(h) for h in re.findall(r"<[^>]*href>([^<]+/)</", xml) if path_of(h).rstrip("/") != card_home.rstrip("/")]
    if not check(len(books) >= 1 and all(b.startswith("/carddav/") for b in books), "address books are listed under /carddav", str(books)):
        return
    uid = f"oc-card-{uuid.uuid4()}"
    url = f"{books[0]}{uid}.vcf"
    card = f"BEGIN:VCARD\r\nVERSION:4.0\r\nUID:{uid}\r\nFN:Pierre Curie\r\nEMAIL:pierre@example.org\r\nEND:VCARD\r\n"
    status, _, _ = http("PUT", url, user, card.encode(), {"Content-Type": "text/vcard"})
    check(status == 201, "PUT a vCard through /carddav", f"HTTP {status}")
    status, _, body = http("GET", url, user)
    check(status == 200 and "Pierre Curie" in body, "GET the vCard back", f"HTTP {status}")


def isolation(cal):
    status, _, _ = propfind(cal, MARIE, "<d:displayname/>", "1")
    check(status in (403, 404), "another OpenCloud user cannot read it", f"HTTP {status}")


def spoofing(principal):
    direct = DIRECT + principal.replace("/caldav/", "/dav/", 1)
    status, _, _ = propfind(direct, None, "<d:displayname/>")
    status, _, _ = http("PROPFIND", direct, None, None, {"Depth": "0", "X-Remote-User": "anyone"})
    check(status == 401, "X-Remote-User sent straight to shuriken is not trusted", f"HTTP {status}")


def first_contact_burst():
    """A new user's client often opens with several requests at once"""
    user = (f"burst{uuid.uuid4().hex[:6]}", "Burst-Request1!")
    body = json.dumps(
        {
            "onPremisesSamAccountName": user[0],
            "displayName": "Burst",
            "mail": f"{user[0]}@example.org",
            "passwordProfile": {"password": user[1]},
            "accountEnabled": True,
        }
    ).encode()
    http("POST", "/graph/v1.0/users", ADMIN, body, {"Content-Type": "application/json"})
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        statuses = list(pool.map(lambda _: http("PROPFIND", "/caldav/", user, None, {"Depth": "0"})[0], range(8)))
    check(statuses == [207] * 8, "a new user's simultaneous first requests all succeed", str(statuses))


def main():
    create_marie()
    found = discovery(ADMIN)
    if found is None:
        sys.exit(1)
    principal, cal_home, card_home = found
    cal = calendar_flow(ADMIN, cal_home)
    contacts_flow(ADMIN, card_home)
    if cal:
        if discovery(MARIE) is not None:
            isolation(cal)
    spoofing(principal)
    first_contact_burst()
    failed = [r for r in results if not r[0]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
