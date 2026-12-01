"""Deploy Agora's versioned SQL with a scoped Management API credential.

Credentials stay in process memory; macOS uses the existing Supabase CLI keychain.
Usage: python3 scripts/deploy_supabase.py PROJECT_REF
"""
from pathlib import Path
import datetime, hashlib, json, os, re, subprocess, sys, urllib.request, urllib.error

ROOT = Path(__file__).resolve().parents[1]
REF = sys.argv[1]
if not re.fullmatch(r'[a-z]{20}', REF):
    raise SystemExit('Invalid project reference')
TOKEN = os.environ.get('SUPABASE_ACCESS_TOKEN')
if not TOKEN:
    TOKEN = subprocess.check_output(['security','find-generic-password','-s','Supabase CLI','-w'],text=True).strip()

def request(path, body=None, method=None):
    data = None if body is None else json.dumps(body).encode()
    req=urllib.request.Request('https://api.supabase.com/v1/'+path,data=data,method=method,headers={'Authorization':'Bearer '+TOKEN,'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req,timeout=55) as r:
            raw=r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        message=e.read().decode()[:2000]
        raise RuntimeError(f'Management API {e.code}: {message}') from None

def query(sql):
    return request(f'projects/{REF}/database/query',{'query':sql})

project=request(f'projects/{REF}')
if project['name']!='agora-personal-live':
    raise SystemExit('Refusing to change a project not named agora-personal-live')
query('''create table if not exists public.agora_migration_log(version text primary key, sha256 text not null, applied_at timestamptz not null default now());
alter table public.agora_migration_log enable row level security;
revoke all on public.agora_migration_log from public,anon,authenticated;''')
applied={x['version']:x['sha256'] for x in query('select version,sha256 from public.agora_migration_log')}
result=[]
for file in sorted((ROOT/'supabase/migrations').glob('*.sql')):
    sql=file.read_text(); digest=hashlib.sha256(sql.encode()).hexdigest(); version=file.stem
    if version in applied:
        if applied[version]!=digest:
            raise RuntimeError(f'Applied migration changed: {version}. Add a new migration.')
        result.append({'version':version,'status':'already_applied'});continue
    # Each migration owns one transaction; include the migration receipt in it.
    sql=re.sub(r'(?im)^commit;\s*$', '', sql)
    sql += f"\ninsert into public.agora_migration_log(version,sha256) values('{version}','{digest}');\ncommit;"
    query(sql)
    result.append({'version':version,'sha256':digest,'status':'applied'})
    print('Applied',version,flush=True)
keys=request(f'projects/{REF}/api-keys')
anon=next(x['api_key'] for x in keys if x['name']=='anon')
env=ROOT/'.env.local'
env.write_text(f'VITE_SUPABASE_URL=https://{REF}.supabase.co\nVITE_SUPABASE_ANON_KEY={anon}\n')
os.chmod(env,0o600)
# Configure AI secrets separately in the hosting project.
receipt={'project_ref':REF,'verified_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'migrations':result,'ai_configuration':'managed_separately'}
(ROOT/'evidence').mkdir(exist_ok=True)
(ROOT/'evidence/supabase-deployment.json').write_text(json.dumps(receipt,indent=2))
print(json.dumps({'project_ref':REF,'migrations':result,'public_client_configuration_written':True}))
