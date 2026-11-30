import { describe, expect, it } from "vitest";

import { captionData, fileKind, isDataFile } from "../src/viewer/components.tsx";

/** Each MIME type with whether it counts as a data file. */
const verdicts = (mimes: string[]) => Object.fromEntries(mimes.map((m) => [m, isDataFile(m)]));

// A data file's page has a caption bar with Download (FileCaption); its tree row carries what the
// caption shows, so an in-shell switch can refill it.
describe("data file caption", () => {
  it("is for files shown in the frame that aren't documents", () => {
    const data = [
      "text/csv",
      "text/tab-separated-values",
      "application/json",
      "text/plain",
      "application/typescript",
      "application/pdf",
      "image/tiff",
    ];
    const others = [
      "text/markdown",
      "text/markdown; charset=utf-8",
      "text/html",
      "image/png",
      "image/svg+xml",
      "application/zip",
      "application/octet-stream",
    ];
    expect(verdicts(data)).toEqual(Object.fromEntries(data.map((m) => [m, true])));
    expect(verdicts(others)).toEqual(Object.fromEntries(others.map((m) => [m, false])));
  });

  it("names the type as the file's own view does", () => {
    expect(fileKind("text/csv")).toBe("CSV");
    expect(fileKind("application/json")).toBe("JSON");
    expect(fileKind("application/vnd.api+json")).toBe("JSON");
    expect(fileKind("application/typescript")).toBe("TypeScript");
    expect(fileKind("text/plain; charset=utf-8")).toBe("Plain text");
    expect(fileKind("application/pdf")).toBe("PDF");
    expect(fileKind("image/tiff")).toBe("TIFF image");
  });

  it("puts the size and type on a data file's tree row only", () => {
    expect(captionData({ size: 978, mime: "text/csv" })).toEqual({
      "data-size": "978 B",
      "data-kind": "CSV",
    });
    expect(captionData({ size: 2_500_000, mime: "application/json" })).toEqual({
      "data-size": "2.4 MB",
      "data-kind": "JSON",
    });
    expect(captionData({ size: 10, mime: "text/markdown" })).toEqual({});
    expect(captionData({ size: 10, mime: "image/png" })).toEqual({});
  });
});
