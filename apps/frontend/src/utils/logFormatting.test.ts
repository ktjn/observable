import { describe, it, expect } from "vitest";
import {
  otelSeverity,
  formatLogMessage,
  formatContextValue,
} from "./logFormatting";

describe("otelSeverity", () => {
  it("returns TRACE with muted tone for severity < 5", () => {
    expect(otelSeverity(1)).toEqual({ label: "TRACE", tone: "muted" });
    expect(otelSeverity(4)).toEqual({ label: "TRACE", tone: "muted" });
    expect(otelSeverity(0)).toEqual({ label: "TRACE", tone: "muted" });
  });

  it("returns DEBUG with muted tone for severity 5–8", () => {
    expect(otelSeverity(5)).toEqual({ label: "DEBUG", tone: "muted" });
    expect(otelSeverity(8)).toEqual({ label: "DEBUG", tone: "muted" });
  });

  it("returns INFO with default tone for severity 9–12", () => {
    expect(otelSeverity(9)).toEqual({ label: "INFO", tone: "default" });
    expect(otelSeverity(12)).toEqual({ label: "INFO", tone: "default" });
  });

  it("returns WARN with warn tone for severity 13–16", () => {
    expect(otelSeverity(13)).toEqual({ label: "WARN", tone: "warn" });
    expect(otelSeverity(16)).toEqual({ label: "WARN", tone: "warn" });
  });

  it("returns ERROR with bad tone for severity 17–20", () => {
    expect(otelSeverity(17)).toEqual({ label: "ERROR", tone: "bad" });
    expect(otelSeverity(20)).toEqual({ label: "ERROR", tone: "bad" });
  });

  it("returns FATAL with bad tone for severity >= 21", () => {
    expect(otelSeverity(21)).toEqual({ label: "FATAL", tone: "bad" });
    expect(otelSeverity(24)).toEqual({ label: "FATAL", tone: "bad" });
    expect(otelSeverity(100)).toEqual({ label: "FATAL", tone: "bad" });
  });
});

describe("formatLogMessage", () => {
  it("passes through a plain string unchanged", () => {
    expect(formatLogMessage("hello world")).toBe("hello world");
  });

  it("extracts the message field from an object", () => {
    expect(formatLogMessage({ message: "extracted message", level: "info" })).toBe(
      "extracted message"
    );
  });

  it("extracts the msg field when message is absent", () => {
    expect(formatLogMessage({ msg: "short msg", ts: 1234567890 })).toBe("short msg");
  });

  it("falls back to key=value pairs when no message/msg/body field exists", () => {
    const result = formatLogMessage({ foo: "bar", count: 3 });
    expect(result).toBe("foo=bar count=3");
  });

  it("returns empty string for null", () => {
    expect(formatLogMessage(null)).toBe("");
  });

  it("returns empty string for undefined", () => {
    expect(formatLogMessage(undefined)).toBe("");
  });

  it("converts a number body to string", () => {
    expect(formatLogMessage(42)).toBe("42");
  });

  it("converts a boolean body to string", () => {
    expect(formatLogMessage(true)).toBe("true");
  });

  it("JSON-serialises an array body (OTLP arrayValue)", () => {
    expect(formatLogMessage(["error", "stacktrace"])).toBe('["error","stacktrace"]');
    expect(formatLogMessage([1, 2, 3])).toBe("[1,2,3]");
  });

  it("extracts message field from JSON-encoded string body", () => {
    expect(formatLogMessage('{"message":"checkout completed","level":"INFO"}')).toBe("checkout completed");
    expect(formatLogMessage('{"msg":"request received","path":"/api"}')).toBe("request received");
  });

  it("formats JSON-encoded body with no message field as key=value pairs", () => {
    expect(formatLogMessage('{"event":"cache_miss","cache":"catalog"}')).toBe("event=cache_miss cache=catalog");
  });

  it("returns plain (non-JSON) string body unchanged", () => {
    expect(formatLogMessage("plain log line")).toBe("plain log line");
  });
});

describe("formatContextValue", () => {
  it("passes through a string unchanged", () => {
    expect(formatContextValue("hello")).toBe("hello");
  });

  it("converts a number to string", () => {
    expect(formatContextValue(42)).toBe("42");
  });

  it("converts a boolean to string", () => {
    expect(formatContextValue(false)).toBe("false");
  });

  it("returns empty string for null", () => {
    expect(formatContextValue(null)).toBe("");
  });

  it("returns empty string for undefined", () => {
    expect(formatContextValue(undefined)).toBe("");
  });

  it("JSON-serialises an object", () => {
    expect(formatContextValue({ a: 1 })).toBe('{"a":1}');
  });

  it("JSON-serialises an array", () => {
    expect(formatContextValue([1, 2, 3])).toBe("[1,2,3]");
  });
});
