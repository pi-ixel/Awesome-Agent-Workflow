// 仅用于绑定导航历史和校验快照，缺少 Web Crypto 时退回内存历史。
export async function navigationDigest(value: string) {
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return undefined;
  }
}
