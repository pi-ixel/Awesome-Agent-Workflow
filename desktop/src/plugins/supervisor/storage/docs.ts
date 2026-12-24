/** Supervisor 数据库的读写；桌面端之外没有文件，只在这次打开期间保留。 */
import type {
  SupervisorDoc,
  SupervisorDocQuery,
  SupervisorDocsHost,
} from "../../host/types.ts";

export type DocStore = SupervisorDocsHost;

const matches = (doc: SupervisorDoc, query: SupervisorDocQuery) =>
  (query.id === undefined || doc.id === query.id) &&
  (query.owner === undefined || doc.owner === query.owner) &&
  (query.state === undefined || doc.state === query.state) &&
  (query.from === undefined || doc.at >= query.from) &&
  (query.to === undefined || doc.at < query.to);

export function createMemoryDocs(): DocStore {
  const kinds = new Map<string, Map<string, SupervisorDoc>>();
  const of = (kind: string) => {
    const docs = kinds.get(kind) ?? new Map<string, SupervisorDoc>();
    kinds.set(kind, docs);
    return docs;
  };
  return {
    list: (query) => {
      const found = [...of(query.kind).values()]
        .filter((doc) => matches(doc, query))
        .sort((a, b) => b.at - a.at);
      return Promise.resolve({
        docs: found.slice(0, query.limit ?? found.length),
        total: found.length,
      });
    },
    put: (kind, docs) => {
      for (const doc of docs) of(kind).set(doc.id, doc);
      return Promise.resolve();
    },
    delete: (query) => {
      const docs = of(query.kind);
      for (const doc of [...docs.values()])
        if (matches(doc, query)) docs.delete(doc.id);
      return Promise.resolve();
    },
  };
}
