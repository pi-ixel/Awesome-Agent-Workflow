import { Univer, LocaleType, mergeLocales } from "@univerjs/core";
import { FUniver } from "@univerjs/core/facade";
import { UniverRenderEnginePlugin } from "@univerjs/engine-render";
import { UniverUIPlugin } from "@univerjs/ui";
import { UniverDocsPlugin } from "@univerjs/docs";
import { UniverDocsUIPlugin } from "@univerjs/docs-ui";
import { UniverDrawingPlugin } from "@univerjs/drawing";
import { UniverLicensePlugin } from "@univerjs-pro/license";
import { UniverSlidesPlugin, type ISlideData } from "@univerjs-pro/slides";
import { UniverSlidesUIPlugin } from "@univerjs-pro/slides-ui";
import designLocale from "@univerjs/design/locale/zh-CN";
import uiLocale from "@univerjs/ui/locale/zh-CN";
import docsLocale from "@univerjs/docs-ui/locale/zh-CN";
import slidesLocale from "@univerjs-pro/slides/locale/zh-CN";
import slidesUILocale from "@univerjs-pro/slides-ui/locale/zh-CN";
import "@univerjs-pro/slides/facade";
import "@univerjs/design/lib/index.css";
import "@univerjs/ui/lib/index.css";
import "@univerjs/docs-ui/lib/index.css";
import "@univerjs-pro/slides-ui/lib/index.css";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
import {
  clientLicense,
  editorHandle,
  type OfficeEditorOptions,
} from "./editor.ts";

export async function openEditor(options: OfficeEditorOptions) {
  const univer = new Univer({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        designLocale,
        uiLocale,
        docsLocale,
        slidesLocale,
        slidesUILocale,
      ),
    },
  });
  try {
    univer.registerPlugins([
      [UniverRenderEnginePlugin],
      [
        UniverUIPlugin,
        { container: options.container, disableAutoFocus: true },
      ],
      [UniverDocsPlugin],
      [UniverDocsUIPlugin],
      [UniverDrawingPlugin],
      [UniverLicensePlugin, { license: clientLicense }],
      [UniverSlidesPlugin],
      [UniverSlidesUIPlugin],
    ]);
    const api = FUniver.newAPI(univer);
    const snapshot = options.snapshot as unknown as ISlideData;
    const width = options.container.clientWidth;
    const available = width - (width <= 500 ? 112 : 150) - 30;
    const zoomRatio = Math.min(
      1,
      Math.max(0.2, available / (snapshot.defaultPageSize?.width ?? 864)),
    );
    const deck = api.createPresentation({ ...snapshot, zoomRatio });
    if (options.isReadOnly) await deck.getPermission().setReadOnly();
    return editorHandle(univer, api, options, {
      snapshot: () => deck.save() as unknown as OfficeSnapshot,
      quote: () => {
        const slide = deck.getActiveSlide();
        return slide
          ? `幻灯片 ${deck.getSlides().findIndex((item) => item.getId() === slide.getId()) + 1}，${slide.getName()}`
          : "";
      },
    });
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
