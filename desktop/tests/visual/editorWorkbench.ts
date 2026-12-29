import { directorySearch } from "../../src/plugins/documents/ui/file-tree/directorySearch.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost, isTauriEnv } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";
import { NativePanelService } from "../../src/plugins/host/filesystem/panelService.ts";

// Only the OS boundaries use synthetic data. Mount the application via its normal entry.
if (isTauriEnv()) throw new Error("Browser fixture only");
const root = "D:/P0-workspace";
const entries = ["SysUserMapper.java", "Other.java", "SysUserService.java", "SysUserServiceImpl.java", "SysUserController.java", "SysUserMapper.xml", "SysUser.java"].map((name) => ({
  path: root + "/" + name,
  name,
  directory: false,
  symlink: false,
}));
const source = `package com.example.system.mapper;

import com.example.system.domain.SysUser;
import java.util.List;

/** 用户数据访问 */
public interface SysUserMapper {

    SysUser selectUserById(Long userId);

    List<SysUser> selectUserList(SysUser user);

    int insertUser(SysUser user);

    int updateUser(SysUser user);

    int deleteUserById(Long userId);
}`;
const samples = [source, "", `package com.example.system.service;

public interface SysUserService {
    SysUser selectUserById(Long userId);
}`, `package com.example.system.service.impl;

@Service
public class SysUserServiceImpl implements SysUserService {

    private final SysUserMapper userMapper;

    @Override
    public SysUser selectUserById(Long userId) {
        return userMapper.selectUserById(userId);
    }
}`, `package com.example.system.controller;

@RestController
@RequestMapping("/system/user")
public class SysUserController {
    public SysUser getInfo(Long userId) {
        return userService.selectUserById(userId);
    }
}`, `<mapper namespace="SysUserMapper">
    <select id="selectUserById" resultType="SysUser">
        SELECT * FROM sys_user WHERE user_id = #{userId}
    </select>
</mapper>`, "public class SysUser {}"];
const hits = samples.flatMap((text, index) => text.split("\n").flatMap((snippet,i) => {
  const matched = "selectUserById";
  const offset = snippet.indexOf(matched);
  return offset < 0 ? [] : [{path: entries[index]!.path, line:i+1, column:offset+1, snippet, matched, snippetOffset:offset, dirty:false}];
}));
const items = hits.filter(h=>h.snippet.includes(".selectUserById")).map(hit=>({path:hit.path, line:hit.line, name:hit.matched, epoch:1, kind:"method", exact:true, range:{start:{line:hit.line-1,character:hit.column-1},end:{line:hit.line-1,character:hit.column-1+hit.matched.length}}}));
const candidate = () => Promise.resolve({items,status:"ok",epoch:1,complete:true,offset:0,total:items.length,ticket:1});
dialogHost.pickDirectory = () => Promise.resolve(root);
Object.assign(NativePanelService.prototype, {
  directory: () => Promise.resolve({ entries, truncated: false }),
  stat: (path: string) => Promise.resolve(entries.find((x) => x.path === path)),
  watch: () => Promise.resolve(() => {}),
  preview: (path: string) => Promise.resolve({
    kind: "text",
    content: path.endsWith('/Other.java') ? [
      "class Other {}",
      "interface Service {",
      "    /** 查询用户",
      "     * @param user 用户信息",
      "     * @return 用户列表",
      "     */",
      "    String find(String user);",
      "}",
    ].join("\n") : source,
    mime: "text/plain",
    bytes: new TextEncoder().encode(source).length,
  }),
});
startDesktopRuntime(undefined, async (context) => {
  // Browser hosts have no native file index. Use the existing directory cursor over the fixture.
  const documents = context.documents;
  documents.openFileSearch = (path) => Promise.resolve(directorySearch(documents, path));
  Object.assign(documents, { codeNavigation: {
    root, id:"capture", current:()=>true, confirm:async()=>true, textConfirm:async()=>true, textClose:()=>{}, invalidate:()=>{},
    textPage:async()=>({items:hits,done:true,partial:false}), symbols:async()=>({items:[],complete:true}),
    cancel:()=>{}, resolveOrList:candidate, candidates:candidate, location:async (p:string)=>p,
    previewCandidate:async (path:string,epoch:number,at:{character:number})=>({text:samples[entries.findIndex(e=>e.path===path)],first:0,column:at.character,epoch}),
  }, preview: async (path:string)=>({kind:"text",content:samples[entries.findIndex(e=>e.path===path)],bytes:200,mime:"text/plain"}) });
  await installDesktopWorkbench(context);
}, {
  createHostBackend: createDemoHost,
  appearanceRoot: document.documentElement,
});
await import("../../src/bootstrap/appMain.tsx");
