"""Transparent activity model; synthetic result bytes are not billing receipts."""
import json
from pathlib import Path
root = Path(__file__).resolve().parents[1] / "docs/efficiency"
before = json.loads((root/"baseline.json").read_text())
after = json.loads((root/"optimized.json").read_text())

def per(data, name, field):
    return data[name][field] / data[name]["iterations"]

scenarios = []
for name, inboxes, threads, union_hours, days in [
    ("all_tabs_closed_no_external_events",0,0,0,30),
    ("one_inbox_8h_22days",1,0,8,22),
    ("one_thread_8h_22days",0,1,8,22),
    ("two_operators_overlapping_inbox_and_thread",1,1,8,22),
    ("three_overlapping_inboxes",3,0,8,22),
    ("two_inboxes_staggered_16h",2,0,16,22),
    ("one_inbox_always_open",1,0,24,30),
]:
    # Each operator is visible for eight hours except the explicit 24h case.
    screen_hours = 24 if union_hours == 24 else 8
    requests = days * screen_hours * 3600/12
    values = {"scenario":name,"inboxes":inboxes,"threads":threads,"activeUnionHoursPerDay":union_hours,
              "days":days,"fallbackRequestsPerMonth":int(requests*(inboxes+threads))}
    # One suspension tail per active day; 24h already covers the entire month.
    active = min(720, days*(union_hours+5/60)) if union_hours else 0
    values["estimatedCuHoursAt0_25Cu"] = round(active*.25,3)
    values["estimatedCuHoursAt0_5Cu"] = round(active*.5,3)
    for label, data in [("before",before),("after",after)]:
        # Staggered operators each have 8h; union16 does not double their screen time.
        values[label] = {"sqlCalls":round(requests*(inboxes*per(data,"activeInbox","sqlCalls")+threads*per(data,"activeThread","sqlCalls"))),
            "databaseResultGB":round(requests*(inboxes*per(data,"activeInbox","resultBytes")+threads*per(data,"activeThread","resultBytes"))/1e9,6)}
    scenarios.append(values)
result={"assumptions":{"pollSeconds":12,"noPushTrafficOrFocusBurstsIncluded":True,"oneSuspensionTailMinutes":5,
    "network":"JSON-serialized driver result bytes, before HTTP framing/TLS; excludes auth provider, webhooks, media and initial navigation",
    "compute":"CU times union of awake hours, not query-duration times CU; min-CU scenario, not measured Neon CPU utilization",
    "separateExternalWakeExample":"40 nonoverlapping 5-minute windows/day add at most 100 awake hours or 25 CU-hours/month at 0.25 CU; overlaps reduce this"},"scenarios":scenarios}
(root/"monthly-projection.json").write_text(json.dumps(result,indent=2)+"\n")
print(json.dumps(result,indent=2))
