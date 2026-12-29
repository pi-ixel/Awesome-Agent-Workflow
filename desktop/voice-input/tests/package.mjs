import {test} from "node:test"
import assert from "node:assert/strict"
import {existsSync} from "node:fs"
import {resolve} from "node:path"
const base=resolve(process.argv[2])
test("offline package ships the trial model, VAD and redistribution notices",()=>{
  for(const file of ["aaw-voice.exe","tinyasr/zh.tzf","tinyasr/silero_vad.onnx","LICENSE.pinyin","LICENSE.tinyasr","LICENSE.silero"]){
    assert.ok(existsSync(resolve(base,file)),file)
  }
  for(const file of ["senseready","onnxruntime.dll","sherpa-onnx-c-api.dll"]){
    assert.ok(!existsSync(resolve(base,file)),file)
  }
})
