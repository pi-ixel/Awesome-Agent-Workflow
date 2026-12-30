import type { AcpTransport } from "../../host/types.ts";

const origins = new WeakMap<AcpTransport, AcpTransport>();

/** Agent 增强层包装进程通道后登记来源，额度按同一物理进程只计一次。 */
export function deriveTransport(
  derived: AcpTransport,
  origin: AcpTransport,
): AcpTransport {
  if (derived !== origin) origins.set(derived, origin);
  return derived;
}

export function transportOrigin(transport: AcpTransport): AcpTransport {
  let current = transport;
  for (let next = origins.get(current); next; next = origins.get(current))
    current = next;
  return current;
}
