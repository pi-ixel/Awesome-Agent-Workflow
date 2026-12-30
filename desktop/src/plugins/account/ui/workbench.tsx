import type { Context } from "cordis";
import { useStore } from "zustand";
import { LogOutIcon } from "../../../shared/ui/icons.tsx";
import { LoginScreen } from "./LoginScreen.tsx";

export const name = "account-workbench";
export const inject = ["account", "workbench"];

export function apply(ctx: Context): void {
  const { account, workbench } = ctx;
  ctx.effect(() => {
    let active = true;
    let warned = false;
    const notifyToolMigration = () => {
      if (warned || !account.state.getState().toolLibrarySaveFailed) return;
      warned = true;
      workbench.showToast({
        message: "本机工具库迁移失败，仍可使用原工具库。下次启动时重试。",
        variant: "warn",
      });
    };
    const release = account.state.subscribe(notifyToolMigration);
    notifyToolMigration();
    void account.refreshSsoProfile().then((user) => {
      if (!active || !user || account.state.getState().currentUser !== user) return;
      workbench.showToast({
        message: user.displayName ? `已切换至 ${user.displayName}` : "已切换 W3 账号",
        variant: "ok",
      });
    });
    return () => {
      active = false;
      release();
    };
  }, "account:startup-profile");
  ctx.effect(() =>
    workbench.register("accessGates", {
      id: "account-login",
      View: function AccountGate({ children, BlockingScreen }) {
        const signedIn = useStore(account.state, (state) => state.currentUser !== null);
        return signedIn ? <>{children}</> : (
          <BlockingScreen label="登录">
            <LoginScreen account={account} />
          </BlockingScreen>
        );
      },
    }),
  );
  ctx.effect(() =>
    workbench.register("sidebarFooters", {
      id: "account-profile",
      View: function AccountFooter({ Footer }) {
        const { currentUser: user, profileCheckedAt } = useStore(account.state);
        if (!user) return <Footer />;
        const name = user.source === "dev" ? user.name : user.displayName;
        const employee = /^\d{5,16}$/.test(user.employeeId)
          ? user.employeeId
          : !user.employeeId
            ? /^[a-z]?(\d{5,16})$/i.exec(user.id)?.[1]
            : undefined;
        const avatarUrl = user.source === "sso" && employee
          ? `https://w3.huawei.com/w3lab/rest/yellowpage/face/${employee}/120?profile=${encodeURIComponent(profileCheckedAt ?? user.loggedInAt)}`
          : undefined;
        return (
          <Footer
            badge={{
              tooltip: [name, user.employeeId && `工号 ${user.employeeId}`].filter(Boolean).join(" · ") || "打开账号菜单",
              name,
              avatar: Array.from(name ?? "")[0] ?? "",
              avatarUrl,
            }}
            menuEntries={[{
              id: "logout",
              label: "退出登录",
              icon: <LogOutIcon className="ui-icon-16" />,
              onSelect: () => {
                void account.logout().catch((error: unknown) => {
                  workbench.showToast({ message: "退出登录失败", details: String(error), variant: "danger" });
                });
              },
            }]}
          />
        );
      },
    }),
  );
}
