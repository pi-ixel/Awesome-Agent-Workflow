"""Verify a staged ops-sidecar binary passed as argv[1] against a temporary SSH/SFTP fixture."""

import base64
import hashlib
import json
import os
import pathlib
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time

import paramiko

exe = str(pathlib.Path(sys.argv[1]).resolve(strict=True))
key = paramiko.RSAKey.generate(2048)
hostkey = "SHA256:" + base64.b64encode(
    hashlib.sha256(key.asbytes()).digest()
).decode().rstrip("=")
secret = secrets.token_hex(16)


class Sftp(paramiko.SFTPServerInterface):
    def stat(self, path):
        return paramiko.SFTPAttributes.from_stat(repo.stat())

    def lstat(self, path):
        return self.stat(path)


# 只响应本地测试程序已登记的命令，绝不执行网络对端传来的命令。
fixture_responses = {}

class Server(paramiko.ServerInterface):
    def check_auth_password(self, user, password):
        return (
            paramiko.AUTH_SUCCESSFUL
            if user == "fixture" and password == secret
            else paramiko.AUTH_FAILED
        )

    def get_allowed_auths(self, user):
        return "password"

    def check_channel_request(self, kind, id):
        return paramiko.OPEN_SUCCEEDED if kind == "session" else 1

    def check_channel_exec_request(self, ch, cmd):
        print("received", cmd[:150], flush=True)

        def answer():
            time.sleep(0.1)
            if cmd == b"cd '/repo' && (\ngit fetch team\n)":
                result = subprocess.run(
                    ["git", "fetch", "team"], cwd=repo, check=False, capture_output=True
                )
                ch.send_exit_status(result.returncode)
            elif cmd == b"cd '/repo' && (\ngit log -1 --format=%H%x00%s\n)":
                ch.sendall(subprocess.check_output(["git","log","-1","--format=%H%x00%s"],cwd=repo))
                ch.send_exit_status(0)
            elif cmd in fixture_responses:
                ch.sendall(fixture_responses.pop(cmd))
                ch.send_exit_status(0)
            else:
                ch.send_exit_status(1)
            ch.close()

        threading.Thread(target=answer, daemon=True).start()
        return True


def serve():
    while True:
        client, _ = sock.accept()

        def handle(conn):
            t = paramiko.Transport(conn)
            t.add_server_key(key)
            t.set_subsystem_handler("sftp", paramiko.SFTPServer, Sftp)
            t.start_server(server=Server())
            channels = []
            while t.is_active():
                ch = t.accept(1)
                if ch:
                    channels.append(ch)

        threading.Thread(target=handle, args=(client,), daemon=True).start()


with tempfile.TemporaryDirectory() as base:
    repo = pathlib.Path(base) / "repo"

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=base).strip()

    git("init", "-b", "main")
    git(
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-m",
        "base",
        "--allow-empty",
    )
    git("clone", "-o", "team", base, str(repo))
    git("branch", "topic")
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    threading.Thread(target=serve, daemon=True).start()
    p = subprocess.Popen(
        [exe],
        env={**os.environ, "OPSCOPILOT_DATA_DIR": base},
        cwd=base,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf8",
    )
    timer = threading.Timer(35, p.kill)
    timer.start()

    def call(method, params):
        print(
            json.dumps({"method": method, "id": method, "params": params}),
            file=p.stdin,
            flush=True,
        )
        for line in p.stdout:
            r = json.loads(line)
            if r.get("id") == method:
                if not r.get("ok"):
                    print("error", str(r.get("error")).replace(secret, "***")[:220])
                return r.get("data", {})
        raise RuntimeError("no reply")

    try:
        data = call(
            "project/connection-create",
            {
                "name": "fixture",
                "host": "127.0.0.1",
                "port": sock.getsockname()[1],
                "user": "fixture",
                "authType": "password",
                "password": secret,
                "hostKey": hostkey,
            },
        )
        connection_id=data["connection"]["id"]
        data = call(
            "project/exec",
            {
                "connectionId": data["connection"]["id"],
                "remoteRoot": "/repo",
                "command": "git fetch team",
                "timeoutSec": 8,
            },
        )
        print("exitCode", data.get("exitCode"))
        assert data["exitCode"] == 0 and git(
            "-C", str(repo), "rev-parse", "team/topic"
        ) == git("rev-parse", "topic")
        print("PASS native sidecar SSH")
        history=call("project/exec",{"connectionId":connection_id,"remoteRoot":"/repo","command":"git log -1 --format=%H%x00%s","timeoutSec":8})
        assert history["exitCode"]==0 and history["stdout"].rstrip("\r\n")==git("rev-parse","HEAD").decode()+"\0base"
        print("PASS native SSH history preserves NUL")
        (repo / "large.txt").write_bytes(("汉字" * 45000 + "\n").encode())
        git("-C", str(repo), "add", "large.txt")
        code = r"""
import {createRemoteGitProvider} from './src/plugins/remoteProject/git/remoteGitProvider.ts';
import {formatRemoteProjectPath} from './src/shared/panelPaths.ts';
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const provider=createRemoteGitProvider({
 getById:()=>({remoteRoot:"/repo",connectionId:"fixture"}),
 execCommand:async ({command})=>{
   console.log(JSON.stringify(command));
   const result=JSON.parse((await input.next()).value);
   assert.equal(result.truncated,false);
   return result;
 }
});
const path=formatRemoteProjectPath("fixture","/repo");
const change={source:"staged",status:"A",oldPath:null,path:"large.txt"};
const a=await provider.diff(path,change);
assert.ok(a.next);
const b=await provider.diff(path,{...change,cursor:a.next});
assert.ok(!b.next);
const expected=execFileSync("git",["-C",process.argv[1],"diff","--cached","--no-color","--","large.txt"],{encoding:"utf8"});
assert.ok(a.patch+b.patch===expected);
input.return();
process.exit(0);
"""
        with subprocess.Popen(
            ["node", "--input-type=module", "-e", code, str(repo)],
            cwd=pathlib.Path(__file__).resolve().parents[1],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8"
        ) as node:
            for line in node.stdout:
                command=json.loads(line)
                shell = "sh"
                if os.name == "nt":
                    shell = pathlib.Path(git("--exec-path").decode()).parents[2] / "bin/bash.exe"
                request = ("cd '/repo' && (\n" + command + "\n)").encode()
                fixture_responses[request] = subprocess.check_output([shell, "-c", command],cwd=repo,timeout=8)
                response=call("project/exec",{"connectionId":connection_id,"remoteRoot":"/repo","command":command,"timeoutSec":8})
                print(json.dumps(response),file=node.stdin,flush=True)
            assert node.wait(timeout=8)==0
        print("PASS native SSH paged diff")
    finally:
        timer.cancel()
        if p.poll() is None:
            p.kill()
        p.wait()
