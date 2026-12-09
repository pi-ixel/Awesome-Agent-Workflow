import { LocaleType, Univer, mergeLocales } from "@univerjs/core";
import { FUniver } from "@univerjs/core/facade";
import { UniverRenderEnginePlugin } from "@univerjs/engine-render";
import { UniverUIPlugin } from "@univerjs/ui";
import { UniverDocsPlugin } from "@univerjs/docs";
import { UniverDocsUIPlugin } from "@univerjs/docs-ui";
import { UniverDrawingPlugin } from "@univerjs/drawing";
import { UniverDrawingUIPlugin } from "@univerjs/drawing-ui";
import { UniverLicensePlugin } from "@univerjs-pro/license";
import { UniverSlidesPlugin } from "@univerjs-pro/slides";
import { UniverSlidesUIPlugin } from "@univerjs-pro/slides-ui";
import { UniverSlidesTablePlugin } from "@univerjs-pro/slides-table";
import { UniverSlidesTableUIPlugin } from "@univerjs-pro/slides-table-ui";
import { UniverSlidesChartPlugin } from "@univerjs-pro/slides-chart";
import { UniverSlidesChartUIPlugin } from "@univerjs-pro/slides-chart-ui";
import Design from "@univerjs/design/locale/zh-CN";
import UI from "@univerjs/ui/locale/zh-CN";
import DocsUI from "@univerjs/docs-ui/locale/zh-CN";
import Slides from "@univerjs-pro/slides/locale/zh-CN";
import SlidesUI from "@univerjs-pro/slides-ui/locale/zh-CN";
import TablesUI from "@univerjs-pro/slides-table-ui/locale/zh-CN";
import ChartUI from "@univerjs-pro/chart-ui/locale/zh-CN";
import SlidesChartUI from "@univerjs-pro/slides-chart-ui/locale/zh-CN";
import "@univerjs-pro/slides/facade";
import "@univerjs-pro/slides-table/facade";
import "@univerjs-pro/slides-chart/facade";
import "@univerjs-pro/chart-ui/facade";
import "@univerjs/design/lib/index.css";
import "@univerjs/ui/lib/index.css";
import "@univerjs/docs-ui/lib/index.css";
import "@univerjs/drawing-ui/lib/index.css";
import "@univerjs-pro/slides-ui/lib/index.css";
import "@univerjs-pro/slides-table-ui/lib/index.css";
import "@univerjs-pro/chart-ui/lib/index.css";
import "@univerjs-pro/slides-chart-ui/lib/index.css";

async function openDeck() {
  const snapshot = await (await fetch("/snapshot.json")).json();
  const univer = new Univer({ locale: LocaleType.ZH_CN, locales: {
    [LocaleType.ZH_CN]: mergeLocales(Design, UI, DocsUI, Slides, SlidesUI, TablesUI, ChartUI, SlidesChartUI),
  }});
  univer.registerPlugins([
    [UniverRenderEnginePlugin],
    [UniverUIPlugin, {container: document.getElementById("app"), disableAutoFocus: true}],
    [UniverDocsPlugin], [UniverDocsUIPlugin], [UniverDrawingPlugin], [UniverDrawingUIPlugin],
    [UniverLicensePlugin],
    [UniverSlidesPlugin], [UniverSlidesUIPlugin],
    [UniverSlidesTablePlugin], [UniverSlidesTableUIPlugin],
    [UniverSlidesChartPlugin], [UniverSlidesChartUIPlugin],
  ]);
  const api = FUniver.newAPI(univer);
  const deck = api.createPresentation({...snapshot, zoomRatio: 1});
  window.reference = { api, deck, snapshot };
}
openDeck().catch(error => { window.referenceError = error.stack; throw error; });
