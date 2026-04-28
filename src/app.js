import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";

const PDF_WORKER_SRC = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).toString();
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}'-]*/u;

const state = {
  selectedItems: [],
  results: [],
  isProcessing: false,
  processedCount: 0,
  totalCount: 0,
};

const elements = {
  fileInput: document.querySelector("#fileInput"),
  dropzone: document.querySelector("#dropzone"),
  processButton: document.querySelector("#processButton"),
  downloadButton: document.querySelector("#downloadButton"),
  clearButton: document.querySelector("#clearButton"),
  copyButton: document.querySelector("#copyButton"),
  fileCountPill: document.querySelector("#fileCountPill"),
  progressText: document.querySelector("#progressText"),
  progressCount: document.querySelector("#progressCount"),
  progressFill: document.querySelector("#progressFill"),
  summaryPdfs: document.querySelector("#summaryPdfs"),
  summaryDone: document.querySelector("#summaryDone"),
  summaryIssues: document.querySelector("#summaryIssues"),
  emptyState: document.querySelector("#emptyState"),
  tableWrap: document.querySelector("#tableWrap"),
  resultsBody: document.querySelector("#resultsBody"),
  toast: document.querySelector("#toast"),
};

initialize();

function initialize() {
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;

  wireEvents();
  refreshIcons();
  render();

  if (!window.JSZip) {
    showToast("PDF tools did not load. Refresh when online.", "error");
  }
}

function wireEvents() {
  elements.fileInput.addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  });

  elements.dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    elements.dropzone.classList.add("is-dragging");
  });

  elements.dropzone.addEventListener("dragleave", () => {
    elements.dropzone.classList.remove("is-dragging");
  });

  elements.dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    elements.dropzone.classList.remove("is-dragging");
    addFiles(event.dataTransfer.files);
  });

  elements.processButton.addEventListener("click", processSelectedFiles);
  elements.downloadButton.addEventListener("click", downloadExcel);
  elements.clearButton.addEventListener("click", clearAll);
  elements.copyButton.addEventListener("click", copyResults);
}

function addFiles(fileList) {
  const files = Array.from(fileList ?? []);
  if (!files.length) {
    return;
  }

  const supported = files.filter((file) => isPdfFile(file) || isZipFile(file));
  const skipped = files.length - supported.length;

  const nextItems = supported.map((file) => ({
    id: makeId(),
    file,
    type: isZipFile(file) ? "zip" : "pdf",
  }));

  state.selectedItems = [...state.selectedItems, ...nextItems];
  state.results = buildQueuedRows(state.selectedItems);
  state.processedCount = 0;
  state.totalCount = 0;

  if (skipped) {
    showToast(`${skipped} unsupported file${skipped === 1 ? "" : "s"} skipped.`, "warning");
  }

  render();
}

function buildQueuedRows(items) {
  return items.map((item) => ({
    id: item.id,
    fileName: item.file.name,
    firstWord: "",
    source: item.type === "zip" ? "ZIP file" : "Upload",
    detail: formatBytes(item.file.size),
    status: item.type === "zip" ? "ZIP queued" : "Ready",
    statusType: "ready",
    kind: item.type,
  }));
}

async function processSelectedFiles() {
  if (state.isProcessing || !state.selectedItems.length) {
    return;
  }

  if (!window.JSZip) {
    showToast("PDF tools did not load. Refresh when online.", "error");
    return;
  }

  state.isProcessing = true;
  state.results = [];
  state.processedCount = 0;
  state.totalCount = 0;
  render();

  try {
    const sources = await expandPdfSources(state.selectedItems);
    state.totalCount = sources.length;

    if (!sources.length) {
      showToast("No PDFs found.", "warning");
      state.isProcessing = false;
      render();
      return;
    }

    state.results = sources.map((source) => createResultRow(source, "Queued", "ready"));
    render();

    for (const source of sources) {
      updateResult(source.id, { status: "Reading", statusType: "reading", detail: "Scanning text" });
      await processPdfSource(source);
      state.processedCount += 1;
      renderProgress();
    }

    const issueCount = state.results.filter((row) => isIssueStatus(row.statusType)).length;
    showToast(issueCount ? `Finished with ${issueCount} issue${issueCount === 1 ? "" : "s"}.` : "Excel is ready.");
  } catch (error) {
    showToast(error.message || "Processing failed.", "error");
  } finally {
    state.isProcessing = false;
    render();
  }
}

async function expandPdfSources(items) {
  const sources = [];

  for (const item of items) {
    if (item.type === "pdf") {
      sources.push({
        id: makeId(),
        fileName: item.file.name,
        source: "Upload",
        sourcePath: item.file.name,
        size: item.file.size,
        getArrayBuffer: () => item.file.arrayBuffer(),
      });
      continue;
    }

    try {
      const zip = await window.JSZip.loadAsync(item.file);
      const pdfEntries = Object.values(zip.files).filter(
        (entry) => !entry.dir && entry.name.toLowerCase().endsWith(".pdf"),
      );

      if (!pdfEntries.length) {
        sources.push(createZipNoticeSource(item.file.name, "No PDFs found in ZIP"));
        continue;
      }

      for (const entry of pdfEntries) {
        sources.push({
          id: makeId(),
          fileName: baseName(entry.name),
          source: item.file.name,
          sourcePath: entry.name,
          size: entry._data?.uncompressedSize ?? 0,
          getArrayBuffer: () => entry.async("arraybuffer"),
        });
      }
    } catch (error) {
      sources.push(createZipNoticeSource(item.file.name, error.message || "Could not read ZIP"));
    }
  }

  return sources;
}

function createZipNoticeSource(fileName, message) {
  return {
    id: makeId(),
    fileName,
    source: "ZIP file",
    sourcePath: fileName,
    size: 0,
    notice: message,
    getArrayBuffer: null,
  };
}

async function processPdfSource(source) {
  if (source.notice) {
    updateResult(source.id, {
      status: "Issue",
      statusType: "warning",
      detail: source.notice,
    });
    return;
  }

  try {
    const buffer = await source.getArrayBuffer();
    const extraction = await extractFirstWord(buffer);

    if (extraction.word) {
      updateResult(source.id, {
        firstWord: extraction.word,
        status: "Done",
        statusType: "done",
        detail: `Page ${extraction.pageNumber}`,
      });
      return;
    }

    updateResult(source.id, {
      status: "No text",
      statusType: "warning",
      detail: "No selectable text found",
    });
  } catch (error) {
    updateResult(source.id, {
      status: "Error",
      statusType: "error",
      detail: cleanErrorMessage(error),
    });
  }
}

async function extractFirstWord(arrayBuffer) {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const word = findFirstWord(textContent.items);

      page.cleanup();

      if (word) {
        return { word, pageNumber };
      }
    }

    return { word: "", pageNumber: null };
  } finally {
    await pdf.destroy();
  }
}

function findFirstWord(items) {
  for (const item of items) {
    if (!item || typeof item.str !== "string") {
      continue;
    }

    const match = item.str.replace(/\s+/g, " ").trim().match(WORD_PATTERN);
    if (match) {
      return match[0];
    }
  }

  return "";
}

function createResultRow(source, status, statusType) {
  return {
    id: source.id,
    fileName: source.fileName,
    firstWord: "",
    source: source.source,
    sourcePath: source.sourcePath,
    detail: source.notice || formatBytes(source.size),
    status,
    statusType,
    kind: source.notice ? "notice" : "pdf",
  };
}

function updateResult(id, patch) {
  state.results = state.results.map((row) => (row.id === id ? { ...row, ...patch } : row));
  render();
}

function render() {
  const selectedCount = state.selectedItems.length;
  const hasRows = state.results.length > 0;
  const hasDownloadableRows = state.results.some((row) => row.kind === "pdf");
  const doneCount = state.results.filter((row) => row.statusType === "done").length;
  const issueCount = state.results.filter((row) => isIssueStatus(row.statusType)).length;
  const pdfCount = state.results.filter((row) => row.kind === "pdf").length;

  elements.fileCountPill.textContent = `${selectedCount} selected`;
  elements.processButton.disabled = state.isProcessing || !selectedCount;
  elements.downloadButton.disabled = state.isProcessing || !hasDownloadableRows || !state.processedCount;
  elements.clearButton.disabled = state.isProcessing || (!selectedCount && !hasRows);
  elements.copyButton.disabled = state.isProcessing || !hasDownloadableRows || !state.processedCount;

  elements.summaryPdfs.textContent = String(pdfCount);
  elements.summaryDone.textContent = String(doneCount);
  elements.summaryIssues.textContent = String(issueCount);

  elements.emptyState.hidden = hasRows;
  elements.tableWrap.hidden = !hasRows;

  renderProgress();
  renderRows();
  refreshIcons();
}

function renderProgress() {
  const total = state.totalCount || 0;
  const done = state.processedCount || 0;
  const percent = total ? Math.round((done / total) * 100) : 0;

  elements.progressFill.style.width = `${percent}%`;
  elements.progressCount.textContent = `${done} / ${total}`;

  if (state.isProcessing) {
    elements.progressText.textContent = total ? "Processing" : "Preparing";
  } else if (done && total && done === total) {
    elements.progressText.textContent = "Complete";
  } else {
    elements.progressText.textContent = state.selectedItems.length ? "Ready" : "Ready";
  }
}

function renderRows() {
  elements.resultsBody.replaceChildren(
    ...state.results.map((row) => {
      const tr = document.createElement("tr");
      tr.append(
        tableCell(row.fileName, "file-cell"),
        tableCell(row.firstWord || "-", "word-cell"),
        tableCell(sourceLabel(row), "source-cell"),
        statusCell(row),
        tableCell(row.detail || "-", "detail-cell"),
      );
      return tr;
    }),
  );
}

function tableCell(value, className) {
  const td = document.createElement("td");
  td.className = className;
  td.textContent = value;
  return td;
}

function statusCell(row) {
  const td = document.createElement("td");
  const badge = document.createElement("span");
  badge.className = `status-badge status-${row.statusType}`;
  badge.textContent = row.status;
  td.append(badge);
  return td;
}

function sourceLabel(row) {
  if (row.source === "Upload") {
    return "Upload";
  }

  return row.sourcePath && row.sourcePath !== row.fileName
    ? `${row.source} / ${row.sourcePath}`
    : row.source;
}

async function downloadExcel() {
  if (!state.results.length) {
    return;
  }

  const rows = buildWorkbookRows();
  const workbookBlob = await createWorkbookBlob(rows);
  const url = URL.createObjectURL(workbookBlob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pdf-first-words-${timestampForFileName()}.xlsx`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function copyResults() {
  const text = buildWorkbookRows()
    .map((row) => row.map((cell) => String(cell).replace(/\t/g, " ")).join("\t"))
    .join("\n");

  try {
    await navigator.clipboard.writeText(text);
    showToast("Results copied.");
  } catch {
    showToast("Clipboard access was blocked by the browser.", "warning");
  }
}

function buildWorkbookRows() {
  const processedAt = new Date().toISOString();
  return [
    ["PDF file", "First word", "Source", "Path", "Status", "Details", "Processed at"],
    ...state.results.map((row) => [
      row.fileName,
      row.firstWord,
      row.source,
      row.sourcePath || row.fileName,
      row.status,
      row.detail,
      processedAt,
    ]),
  ];
}

async function createWorkbookBlob(rows) {
  const zip = new window.JSZip();
  zip.file("[Content_Types].xml", contentTypesXml());
  zip.folder("_rels").file(".rels", rootRelationshipsXml());

  const xl = zip.folder("xl");
  xl.file("workbook.xml", workbookXml());
  xl.file("styles.xml", stylesXml());
  xl.folder("_rels").file("workbook.xml.rels", workbookRelationshipsXml());
  xl.folder("worksheets").file("sheet1.xml", worksheetXml(rows));

  return zip.generateAsync({
    type: "blob",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function worksheetXml(rows) {
  const lastColumn = columnName(rows[0].length);
  const sheetRows = rows
    .map((row, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const cells = row
        .map((value, columnIndex) => {
          const cellRef = `${columnName(columnIndex + 1)}${rowNumber}`;
          const style = rowIndex === 0 ? ' s="1"' : "";
          return `<c r="${cellRef}" t="inlineStr"${style}><is><t>${escapeXml(value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join("");

  return xmlDeclaration(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastColumn}${rows.length}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>
    <col min="1" max="1" width="34" customWidth="1"/>
    <col min="2" max="2" width="18" customWidth="1"/>
    <col min="3" max="3" width="28" customWidth="1"/>
    <col min="4" max="4" width="40" customWidth="1"/>
    <col min="5" max="5" width="16" customWidth="1"/>
    <col min="6" max="6" width="30" customWidth="1"/>
    <col min="7" max="7" width="25" customWidth="1"/>
  </cols>
  <sheetData>${sheetRows}</sheetData>
  <autoFilter ref="A1:${lastColumn}${rows.length}"/>
</worksheet>`);
}

function workbookXml() {
  return xmlDeclaration(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="First Words" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`);
}

function stylesXml() {
  return xmlDeclaration(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><color theme="1"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`);
}

function contentTypesXml() {
  return xmlDeclaration(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`);
}

function rootRelationshipsXml() {
  return xmlDeclaration(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
}

function workbookRelationshipsXml() {
  return xmlDeclaration(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
}

function xmlDeclaration(body) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;
}

function columnName(index) {
  let name = "";
  let current = index;

  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - remainder) / 26);
  }

  return name;
}

function clearAll() {
  state.selectedItems = [];
  state.results = [];
  state.isProcessing = false;
  state.processedCount = 0;
  state.totalCount = 0;
  render();
}

function refreshIcons() {
  if (window.lucide) {
    window.lucide.createIcons({
      attrs: {
        "stroke-width": 1.8,
      },
    });
  }
}

function showToast(message, type = "") {
  elements.toast.textContent = message;
  elements.toast.className = `toast ${type}`.trim();
  elements.toast.hidden = false;

  window.clearTimeout(showToast.timeoutId);
  showToast.timeoutId = window.setTimeout(() => {
    elements.toast.hidden = true;
  }, 3600);
}

function isPdfFile(file) {
  return file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
}

function isZipFile(file) {
  const type = file.type.toLowerCase();
  return file.name.toLowerCase().endsWith(".zip") || type.includes("zip");
}

function isIssueStatus(statusType) {
  return statusType === "warning" || statusType === "error";
}

function baseName(path) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

function formatBytes(bytes) {
  if (!bytes) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function makeId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function cleanErrorMessage(error) {
  const message = error?.message || "Could not read PDF";
  return message.replace(/^Error:\s*/i, "").slice(0, 180);
}

function timestampForFileName() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}
