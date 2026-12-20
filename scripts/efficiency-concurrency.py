"""Disposable PostgreSQL, real independent connections; never uses env DB URLs.
Requires local PostgreSQL initdb/pg_ctl/psql. No network listener or provider calls.
"""
import concurrent.futures
import json
import pathlib
import re
import subprocess
import tempfile
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]

def main():
    with tempfile.TemporaryDirectory(prefix="obp-efficiency-") as temp:
        data = pathlib.Path(temp) / "data"
        sock = pathlib.Path(temp) / "socket"
        sock.mkdir()
        subprocess.run(["initdb", "-D", str(data), "-A", "trust", "--no-locale"], check=True, capture_output=True)
        subprocess.run(["pg_ctl", "-D", str(data), "-l", str(pathlib.Path(temp)/"postgres.log"), "-o", f"-k {sock} -p 55481 -c listen_addresses=''", "-w", "start"], check=True, capture_output=True)
        def sql(source):
            return subprocess.run(["psql", "-X", "-h", str(sock), "-p", "55481", "-d", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", source], check=True, capture_output=True, text=True).stdout.strip()
        try:
            for file in sorted((ROOT / "db/migrations").glob("*.sql")):
                sql(file.read_text())
            business = "a1111111-1111-4111-8111-111111111111"
            conversation = str(uuid.uuid4())
            sql(f"INSERT INTO conversations(id,business_id,remote_phone_e164,created_at,updated_at) VALUES('{conversation}','{business}','+19025559876',now(),now())")
            def reserve(_):
                return sql(f"SELECT coalesce(obp_reserve_rate_limit('{uuid.uuid4()}','concurrent','{conversation}','send',2,100,100,100),'admitted')")
            start = time.perf_counter()
            with concurrent.futures.ThreadPoolExecutor(max_workers=20) as pool:
                results = list(pool.map(reserve, range(20)))
            if results.count("admitted") != 2:
                raise RuntimeError(f"Expected 2 admitted rate-limit reservations, got: {results}")
            remaining = sql("SELECT count(*) FROM rate_limit_events WHERE user_id='concurrent'")
            if remaining != "2":
                raise RuntimeError(f"Expected 2 persisted rate-limit events, got: {remaining}")
            campaign = str(uuid.uuid4())
            # A draft synthetic ledger is sufficient to exercise claimNextRecipient;
            # no provider or approval/send workflow is invoked by a claim.
            sql(f"INSERT INTO campaigns(id,business_id,name,brand,campaign_type,status,booking_url,timezone,created_by,created_at,updated_at) VALUES('{campaign}','{business}','synthetic','Synthetic','september_winback','draft','https://example.test','America/Halifax','synthetic',now(),now())")
            for i in range(10):
                sql(f"INSERT INTO campaign_recipients(id,campaign_id,phone_e164,cohort,template_key,eligibility,send_status,created_at,updated_at) VALUES('{uuid.uuid4()}','{campaign}','+1902555{i:04}','synthetic','synthetic','ready','pending',now(),now())")
            source = (ROOT / "lib/campaigns/sender.ts").read_text().split("export async function claimNextRecipient",1)[1]
            claim = re.search(r"db.execute\(sql`(.*?)`\)", source, re.S).group(1)
            def take(_):
                query = claim.replace("${campaignId}", f"'{campaign}'").replace("${attemptId}", f"'{uuid.uuid4()}'")
                result = sql(query)
                return result.split("|",1)[0] if result else None
            with concurrent.futures.ThreadPoolExecutor(max_workers=20) as pool:
                claimed = [value for value in pool.map(take, range(20)) if value]
            if len(claimed) != 10 or len(set(claimed)) != 10:
                raise RuntimeError(f"Expected 10 unique campaign claims, got: {claimed}")
            sql(f"INSERT INTO conversations(id,business_id,remote_phone_e164,last_message_at,created_at,updated_at) SELECT gen_random_uuid(),'{business}','+1800' || lpad(i::text,7,'0'), now()-make_interval(mins => i),now(),now() FROM generate_series(1,2000) AS i")
            sql("ANALYZE conversations")
            plan_sql = f"SELECT c.id,c.remote_phone_e164,c.last_message_at,c.updated_at,r.last_read_at FROM conversations c LEFT JOIN conversation_reads r ON r.conversation_id=c.id AND r.user_id='synthetic' WHERE c.business_id='{business}' ORDER BY c.last_message_at DESC,c.updated_at DESC,c.id DESC LIMIT 101"
            plan = json.loads(sql("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + plan_sql))
            (ROOT / "docs/efficiency/inbox-plan.json").write_text(json.dumps(plan,indent=2)+"\n")
            report = {"engine": sql("SELECT version()"), "rateLimit": {"connections":20,"admitted":2,"rejected":18}, "campaignClaims": {"connections":20,"recipients":10,"uniqueClaims":len(set(claimed))}, "elapsedMs": round((time.perf_counter()-start)*1000,2)}
            (ROOT / "docs/efficiency/concurrency.json").write_text(json.dumps(report, indent=2)+"\n")
            print(json.dumps(report, indent=2))
        finally:
            subprocess.run(["pg_ctl", "-D", str(data), "-m", "fast", "-w", "stop"], check=True, capture_output=True)

if __name__ == "__main__":
    main()
