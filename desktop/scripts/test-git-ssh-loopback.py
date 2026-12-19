"""Run with Python + paramiko and Node 24+. No user SSH configuration needed."""

import shlex
import re
import json
import socket
import subprocess
import tempfile
import threading
from pathlib import Path

import paramiko


class Endpoint(paramiko.ServerInterface):
    def check_auth_publickey(self, username, key):
        return paramiko.AUTH_SUCCESSFUL if key == client_key else paramiko.AUTH_FAILED

    def check_channel_request(self, kind, chanid):
        return paramiko.OPEN_SUCCEEDED if kind == "session" else 1

    def check_channel_exec_request(self, channel, command):
        self.request = command.decode()
        return True


def git(directory, *args):
    return subprocess.check_output(["git", *args], cwd=directory, text=True).strip()


def execute(command):
    # Only fixture-owned commands, no shell.
    assert command in {
        "git rev-parse HEAD",
        "git --literal-pathspecs log --topo-order -201 --decorate=short --fixed-strings -i --format=%H%x00%P%x00%s%x00%an%x00%ct%x00%D --skip=0 --all --",
        "git ls-remote --refs team refs/heads/topic",
        "git remote get-url --push --all team",
        "git remote get-url --all team",
        "git ls-remote --refs team refs/heads/review",
        "git push team " + git(checkout, "rev-parse", "HEAD") + ":refs/heads/review",
        "git pull --no-edit team topic",
        "git fetch team",
        "git switch topic",
        "git branch --show-current",
        "git for-each-ref --format='%(upstream)' refs/heads/main",
        "git for-each-ref --format='%(upstream)' refs/heads/topic",
    } or re.fullmatch(r"git log --oneline --name-status (?:[0-9a-f]{40}\.\.)?[0-9a-f]{40} --",command), command
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        client = paramiko.Transport(
            socket.create_connection(listener.getsockname(), timeout=5)
        )
        server = paramiko.Transport(listener.accept()[0])
        endpoint = Endpoint()
        server.add_server_key(host_key)
        server.start_server(event=threading.Event(), server=endpoint)
        try:
            client.connect(hostkey=host_key, username="fixture", pkey=client_key)
            channel = client.open_session(timeout=5)
            channel.settimeout(5)
            peer = server.accept(5)
            channel.exec_command(command)
            assert endpoint.request == command
            output = git(checkout, *shlex.split(endpoint.request)[1:])
            calls.append(command)
            if command == "git switch topic" or (command.startswith("git pull ") and drop_pull) or (
                command.startswith("git push ") and drop_push
            ):
                server.close()  # command completed but reply lost
                assert channel.recv_exit_status() == -1
                return None
            if output:
                peer.sendall(output.encode())
            peer.send_exit_status(0)
            return {
                "stdout": channel.recv(4096).decode() if output else "",
                "exitCode": channel.recv_exit_status(),
                "stderr": "",
                "timedOut": False,
                "cancelled": False,
                "truncated": False,
                "opId": "fixture",
            }
        finally:
            server.close()
            client.close()


def exercise(body):
    code = (
        """
import {createRemoteGitProvider} from './src/plugins/remoteProject/git/remoteGitProvider.ts';
import {formatRemoteProjectPath} from './src/shared/panelPaths.ts';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const path=formatRemoteProjectPath("fixture","/repo");
let connectionId="test";
const backend={
 gitStatus:async()=>({repoRoot:"/repo",branch:(await backend.execCommand({remoteRoot:"/repo",connectionId,command:"git branch --show-current"})).stdout,changes:[],watchPaths:[]}),
 getById:()=>({workspacePath:path,connectionId,remoteRoot:"/repo"}),
 execCommand:async request=>{
  assert.equal(request.remoteRoot,"/repo");
  assert.equal(request.connectionId,connectionId);
  console.log(JSON.stringify(request.command));
  const result=JSON.parse((await input.next()).value);
  if(!result)throw new Error("offline");
  return result;
 }
};
const provider=createRemoteGitProvider(backend);
"""
        + body
        + "\nprocess.stdin.destroy();"
    )
    with subprocess.Popen(
        ["node", "--input-type=module", "-e", code],
        cwd=Path(__file__).resolve().parents[1],
        text=True,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as node:
        try:
            for line in node.stdout:
                print(
                    json.dumps(execute(json.loads(line))), file=node.stdin, flush=True
                )
            assert node.wait(timeout=10) == 0
        finally:
            if node.poll() is None:
                node.kill()


if __name__ == "__main__":
    client_key = paramiko.RSAKey.generate(2048)
    host_key = paramiko.RSAKey.generate(2048)
    calls = []
    drop_push = False
    drop_pull = False
    with tempfile.TemporaryDirectory() as base:
        checkout = Path(base) / "checkout"
        git(base, "init", "-b", "main")
        git(
            base,
            "-c",
            "user.name=fixture",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "first",
        )
        git(base, "clone", "-o", "team", base, str(checkout))
        git(base, "branch", "topic")
        exercise(
            'await provider.action(path,{kind:"fetch",remote:"team",prune:false});'
        )
        assert git(checkout, "rev-parse", "team/topic") == git(
            base, "rev-parse", "topic"
        )
        print("PASS SSH Fetch team")
        exercise("""
await assert.rejects(provider.action(path,{kind:"switch",branch:"topic",carry:"safe"}),/结果未知/);
connectionId="reconnected";
await assert.rejects(provider.action(path,{kind:"switch",branch:"topic",carry:"safe"}),/先刷新/);
const status=await provider.status(path);
assert.equal(status.branch,"topic");
assert.match(status.watchWarning,/已切换到 topic/);
""")
        assert calls == [
            "git fetch team",
            "git switch topic",
            "git branch --show-current",
        ]
        print("PASS SSH lost reply, reconnect without replay")
        exercise("""
const log = await provider.historyLog(path,{});
assert.equal(log.split(String.fromCharCode(0))[2],"first");
const preview = await provider.action(path,{kind:"previewPush",remote:"team",branch:"review"});
assert.match(preview.text,/first/);
""")
        print("PASS SSH history and push impact")
        git(base, "switch", "topic")
        git(
            base,
            "-c",
            "user.name=fixture",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "second",
        )
        exercise(
            'await provider.action(path,{kind:"pull",remote:"team",branch:"topic",strategy:"default"});'
        )
        assert git(checkout, "rev-parse", "HEAD") == git(base, "rev-parse", "topic")
        print("PASS SSH fast-forward pull")
        git(base,"-c","user.name=fixture","-c","user.email=test@example.org","commit","--allow-empty","-m","third")
        drop_pull = True
        calls.clear()
        exercise("""
await assert.rejects(provider.action(path,{kind:"pull",remote:"team",branch:"topic",strategy:"default"}),/结果未知/);
const status=await provider.status(path);
assert.match(status.watchWarning,/HEAD 已与 .* 一致/);
""")
        assert calls.count("git pull --no-edit team topic")==1
        assert git(checkout,"rev-parse","HEAD")==git(base,"rev-parse","topic")
        print("PASS SSH interrupted pull verified without replay")
        exercise("""
const target={remote:"team",branch:"review"};
const preview=await provider.action(path,{kind:"previewPush",...target});
assert.equal(preview.remoteOid,"");
assert.ok(preview.token);
await assert.rejects(provider.action(path,{kind:"push",...target,token:"stale",force:false}),/重新预览/);
await provider.action(path,{kind:"push",...target,token:preview.token,force:false});
""")
        assert (
            calls.count(
                "git push team "
                + git(checkout, "rev-parse", "HEAD")
                + ":refs/heads/review"
            )
            == 1
        )
        assert git(base, "rev-parse", "review") == git(checkout, "rev-parse", "HEAD")
        print("PASS SSH push preview, stale rejection and push")
        drop_push = True
        git(
            checkout,
            "-c",
            "user.name=fixture",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "lost push",
        )
        calls.clear()
        exercise("""
const target={remote:"team",branch:"review"};
const preview=await provider.action(path,{kind:"previewPush",...target});
await assert.rejects(provider.action(path,{kind:"push",...target,token:preview.token,force:false}),/结果未知/);
const verified=await provider.status(path);
assert.match(verified.watchWarning,/远端分支已指向预览提交/);
""")
        assert sum(command.startswith("git push ") for command in calls) == 1
        assert calls[-1] == "git ls-remote --refs team refs/heads/review"
        print("PASS SSH push verified after reconnect without replay")
