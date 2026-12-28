"""Read only the original public snapshot or one fully exited isolated instance."""
import sys,os,pathlib,hashlib,shutil,json,sqlite3,re,stat
from contextlib import closing
E=os.environ
assert __debug__ and E["GITHUB_ACTIONS"]=="true" and E["RUNNER_ENVIRONMENT"]=="github-hosted" and E["GITHUB_EVENT_NAME"]=="workflow_dispatch" and E["CHECKS_ONLY"]=="true"
assert E["GITHUB_REF"]=="refs/heads/codex/isolated-cache-interrupted-e95e75fa" and E["CANDIDATE"]=="e95e75fa0e108f2fb402cc81cb3ee400b0381064"
id_,owner,mode=E["EDITOR_UI_ID"],E["CACHE_APP_OWNER"],E["EDITOR_UI_MODE"]
assert all(re.fullmatch("[0-9a-f]{32}",k) for k in [id_,owner])
sequence="cold warm interrupted recovered equal one clear rebuild revoke off again remove".split()
assert mode in sequence+["preflight"] and (mode in ("cold","preflight"))==(owner==id_)
assert sys.argv[1] in ["before","after"]
before=sys.argv[1]=="before"
def checked(p,dir_=False):
    for parent in (p,*p.parents):
        m=parent.lstat()
        assert not (m.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        if parent!=p or dir_: assert stat.S_ISDIR(m.st_mode)
        else: assert stat.S_ISREG(m.st_mode) and m.st_nlink==1
    return p
p=pathlib.Path
temp=checked(p(E["RUNNER_TEMP"]),True)
root=checked(temp/"cache-workbench",True)
run=checked(root/("run-"+id_),True)
hub=checked(root/("run-"+owner),True)
local=checked(p(E["CACHE_VM_LOCAL"]),True)
assert local==hub/"vm"/"AppData"/"Local"
data=local/("com.aaw.i1.cache."+owner)
assert local.is_absolute() and temp.is_absolute() and local.drive and temp.drive
if before and owner==id_:
    assert not os.path.lexists(data) and not os.path.lexists(hub/"webview")
else:
    assert checked(data/"test-owner").read_text("ascii")==owner
    checked(hub/"webview",True)
fixture=checked(hub/"fixture",True)
if not before:
    rr=json.loads(checked(run/"run.json").read_bytes())
    assert rr["id"]==id_ and rr["mode"]==mode and not rr["rc"] and not rr["sink"] and int(rr["after"].split(",")[1])==0
if mode=="preflight":
    assert not any(fixture.iterdir()) and not os.path.lexists(data/"navigation-v1")
    sys.exit(0)
position=sequence.index(mode)
if before and position:
    prev=checked(hub/("complete-"+sequence[position-1])).read_text("ascii")
    assert re.fullmatch("[0-9a-f]{32}",prev)
    assert checked(root/("run-"+prev)/"contained").read_text("ascii")==prev
def digest(b): return hashlib.sha256(b).hexdigest()
archive=checked(temp/"RuoYi-Vue",True)
manifest=checked(temp/"RuoYi-Vue.json").read_bytes()
assert digest(manifest)=="3b78f7d8296caedf0cd72ec5c0b99726a9951d806fbea45fcb213e600ddd2840"
files=json.loads(manifest)
assert len(files)==334
def verify(base,expected):
    seen={}
    for item in base.rglob("*"):
        if item.is_dir(): checked(item,True)
        else: seen[item.relative_to(base).as_posix()]=digest(checked(item).read_bytes())
    assert seen==expected,"unexpected fixture hash"
if mode=="cold" and before:
    assert not any(fixture.iterdir())
    verify(archive,files)
    shutil.copytree(archive,fixture,dirs_exist_ok=True)
base="ruoyi-system/src/main/java/com/ruoyi/system/service/"
targets={"equal":base+"impl/SysUserServiceImpl.java","one":base+"ISysUserService.java"}
for key,target in targets.items():
    if position<sequence.index(key): continue
    raw=checked(archive/target).read_bytes()
    assert digest(raw)==files[target]
    nl=b"\r\n" if b"\r\n" in raw else b"\n"
    method=b"    public SysUser selectUserById(Long userId)"
    if key=="equal":
        needle=b"    @Override"+nl+method
        new=b" "*(4-len(nl))+b"@Override"+nl+nl+method
        assert len(needle)==len(new)
    else:
        needle=method+b";"
        new=nl+needle
    assert raw.count(needle)==1
    replaced=raw.replace(needle,new)
    if before and key==mode:
        verify(fixture,files)
        loc=checked(fixture/target)
        m=loc.stat()
        assert m.st_ino and loc.read_bytes()==raw
        loc.write_bytes(replaced)
        if key=="equal": os.utime(loc,ns=(m.st_atime_ns,m.st_mtime_ns))
        n=loc.stat()
        assert n.st_ino==m.st_ino
        if key=="equal": assert n.st_size==m.st_size and n.st_mtime_ns==m.st_mtime_ns
        print("CACHE external edit",mode,"changedFiles=1 sameIdentity=true sameSize=",n.st_size==m.st_size,"sameWriteTime=",n.st_mtime_ns==m.st_mtime_ns)
    files[target]=digest(replaced)
verify(fixture,files)
print("CACHE validated",sys.argv[1],mode,"files",len(files))
if before and mode=="interrupted":
    nav=checked(data/"navigation-v1",True)
    assert not os.path.lexists(nav/"grants-v1.uncommitted")
    ledger=checked(nav/"grants-v1")
    raw=ledger.read_bytes()
    assert raw.endswith(b"\nclean-v1") and len(raw)<1_048_576
    records=json.loads(raw[:-len(b"\nclean-v1")])
    assert len(records)==1 and next(iter(records.values()))["generation"]==json.loads(checked(hub/"active-warm").read_bytes())
    assert digest(raw)==json.loads(checked(hub/"receipt-warm").read_bytes())["ledgerHash"]
    partial=raw[:-3]
    with (hub/"expected-uncommitted").open("xb") as f: f.write(partial)
    with ledger.open("r+b") as f:
        opened=os.fstat(f.fileno())
        assert opened.st_nlink==1 and opened.st_ino and os.path.samestat(opened,ledger.lstat()) and f.read()==raw
        f.truncate(len(partial))
        f.flush()
        os.fsync(f.fileno())
    assert checked(ledger).read_bytes()==partial
    print("CACHE simulated interrupted final marker",digest(partial))
if before: sys.exit(0)
nav=checked(data/"navigation-v1",True)
raw=checked(nav/"grants-v1").read_bytes()
summary={"phase":mode,"ledgerBytes":len(raw),"ledgerHash":digest(raw)}
if position>=sequence.index("interrupted"):
    original=checked(hub/"expected-uncommitted").read_bytes()
    assert checked(nav/"grants-v1.uncommitted").read_bytes()==original
    summary["archiveHash"]=digest(original)
def dump(name,obj):
    with (hub/name).open("x",encoding="ascii") as f: json.dump(obj,f)
def load(name):
    return json.loads(checked(hub/name).read_bytes())
def directory_identity(raw):
    # Admit exactly the trusted absolute local path, or its extended drive spelling.
    # Never resolve arbitrary ledger input or print the path on failure.
    why="drive"
    try:
        expected=str(fixture.resolve(strict=True))
        if not re.fullmatch(r"[a-zA-Z]:\\[^:]+",expected) or str(fixture)!=expected:
            raise ValueError
        why="spelling"
        if not isinstance(raw,str) or raw not in (expected,"\\\\?\\"+expected):
            raise ValueError
        why="reparse"
        actual=checked(p(raw),True)
        local_fixture=checked(fixture,True)
        why="samefile"
        if not os.path.samefile(actual,local_fixture):
            raise ValueError
        why="directory-id"
        def fileid(path):
            s=os.stat(path,follow_symlinks=False)
            if not stat.S_ISDIR(s.st_mode) or s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT or not s.st_dev or not s.st_ino:
                raise ValueError
            return (s.st_dev,s.st_ino)
        trusted=fileid(local_fixture)
        if fileid(actual)!=trusted or fileid(checked(local_fixture,True))!=trusted:
            raise ValueError
        print("CACHE directory verified",("local" if raw==expected else "extended"),"samefile=true directoryId=true")
    except Exception:
        raise SystemExit("CACHE directory check rejected: "+why) from None
if mode in ["clear","remove"]:
    assert raw==b"{}\nclean-v1","forgotten project remains in ledger"
    previous=load("active-"+sequence[position-1])
    assert re.fullmatch("[0-9a-f]{32}",previous)
    assert not os.path.lexists(nav/previous/"index-v1.sqlite"),"old recognized SQLite not retired"
    if mode=="remove":
        values=json.loads(checked(data/"configuration"/"preferences.json").read_bytes())
        project=json.loads(values["aaw-desktop/workspace/v1"])
        assert not project["recent"] and not project["favorites"]
        directory_identity(project["removedProjects"][0]["path"])
    summary["reusable"]=False
else:
    suffix=b"\nclean-v1"
    assert raw.endswith(suffix),"missing clean shutdown marker"
    ledger=json.loads(raw[:-len(suffix)])
    assert len(ledger)==1
    record=next(iter(ledger.values()))
    directory_identity(record["identity"][0])
    generation=record["generation"]
    assert re.fullmatch("[0-9a-f]{32}",generation)
    genHash=digest(generation.encode())
    if mode=="cold":dump("initial-generation",genHash)
    elif mode=="interrupted":
        assert load("initial-generation")!=genHash
        dump("recovered-generation",genHash)
    elif mode=="rebuild":
        assert load("recovered-generation")!=genHash
        assert load("initial-generation")!=genHash
        dump("second-generation",genHash)
    else: assert load("initial-generation" if mode=="warm" else "recovered-generation" if position<sequence.index("clear") else "second-generation")==genHash
    dump("active-"+mode,generation)
    directory=checked(nav/generation,True)
    assert checked(directory/"registered-v1").read_text("ascii")==generation
    db=checked(directory/"index-v1.sqlite")
    assert db.read_bytes()[:16]==b"SQLite format 3\x00"
    for ext in ["-wal","-journal"]:
        other=db.with_name(db.name+ext)
        assert not os.path.lexists(other) or checked(other).stat().st_size==0
    dbHash=digest(db.read_bytes())
    rows={}
    xml_rows=0
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro&immutable=1",uri=True)) as con:
        con.execute("PRAGMA trusted_schema=OFF")
        con.execute("PRAGMA query_only=ON")
        assert con.execute("SELECT type FROM sqlite_master WHERE name='shared_facts_v1'").fetchall()==[("table",)]
        for uri,provider,version,source in con.execute("SELECT uri,provider,version,source FROM shared_facts_v1"):
            if uri.lower().endswith(".xml"): xml_rows+=1
            key=next((k for k,t in targets.items() if uri.lower().endswith("/"+t.lower())),digest((uri+"\n"+provider).encode()))
            assert key not in rows and len(source)>0
            rows[key]=[version,digest(source)]
    assert dbHash==digest(db.read_bytes())
    assert set(targets)<=set(rows),"navigation target missing from saved facts"
    changes=None
    if mode in ["warm","recovered","equal","one","revoke","off","again"]:
        prev=load("facts-"+sequence[position-1])
        changed={k for k in set(rows)|set(prev) if prev.get(k)!=rows.get(k)}
        changes=len(changed)
        assert changed==({mode} if mode in targets else set()),"unexpected source fingerprint changes"
    if mode=="off":
        assert load("receipt-revoke")["sqliteSHA256"]==dbHash,"disabled startup changed SQLite"
    dump("facts-"+mode,rows)
    summary.update(reusable=True,newGeneration=mode in ["cold","rebuild","interrupted"],facts=len(rows),xmlFacts=xml_rows,changedFacts=changes,sqliteBytes=db.stat().st_size,sqliteSHA256=dbHash)
print("CACHE receipt",json.dumps(summary))
dump("receipt-"+mode,summary)
with (hub/("complete-"+mode)).open("x",encoding="ascii") as f:f.write(id_)
