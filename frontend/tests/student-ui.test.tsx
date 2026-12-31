import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import StudentHome from "@/app/demo/student/page";
import { useDemoStore, setEngineContextFactory } from "@/lib/demo/store";
import { createSeedData } from "@/lib/demo/seed";
import { services } from "@/lib/services";
import { ALL_CHECKS, NOW, testCtx } from "./helpers";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/demo/student",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

beforeEach(() => {
  // The product defaults to Bahasa Melayu; these assertions intentionally
  // exercise the English copy and must opt into it explicitly.
  window.localStorage.setItem("unimail-locale", "en");
  setEngineContextFactory(testCtx);
  useDemoStore.setState({ data: createSeedData(NOW), hydrated: true, role: "student" });
});

describe("unified student dashboard", () => {
  it("shows the processing message and provides no pickup QR action", () => {
    render(<StudentHome />);
    expect(screen.getAllByText("Being prepared").length).toBeGreaterThan(0);
    const processingParcel = document.getElementById("parcel-p-001");
    expect(processingParcel).not.toBeNull();
    fireEvent.click(within(processingParcel!).getByRole("button", { name: /MY123456789/ }));
    expect(within(processingParcel!).getByText("We'll email you when it's ready. No need to visit yet.")).toBeInTheDocument();
    expect(within(processingParcel!).queryByRole("button", { name: /Show Pickup QR/i })).toBeNull();
  });

  it("opens the QR modal only after the staff workflow marks the parcel ready", async () => {
    render(<StudentHome />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { await services.parcels.markReady("p-001", ALL_CHECKS); });
    fireEvent.click(within(document.getElementById("parcel-p-001")!).getByRole("button", { name: /Show Pickup QR/i }));
    expect(await screen.findByRole("dialog", { name: /Pickup QR/ })).toBeInTheDocument();
    expect(screen.getByTitle(/Pickup QR: MY123456789/)).toBeInTheDocument();
  });

  it("searches tracking numbers and explains unknown parcels", async () => {
    render(<StudentHome />);
    const trackingInput = screen.getByRole("textbox", { name: "Find a parcel" });
    fireEvent.change(trackingInput, { target: { value: "UNKNOWN123" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("No matching parcel in your account.")).toBeInTheDocument();
    expect(screen.getByText(/Check the number or ask the parcel centre/)).toBeInTheDocument();

    fireEvent.change(trackingInput, { target: { value: "MY123456789" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect((await screen.findAllByText("MY123456789")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Being prepared").length).toBeGreaterThan(0);
  });

  it("expands multiple parcels without navigating away", () => {
    render(<StudentHome />);
    expect(screen.getByText("JT7788123456")).toBeInTheDocument();
    expect(screen.getByText("SPXMY041234567")).toBeInTheDocument();
  });

  it("reflects Staff status changes from the shared store", async () => {
    render(<StudentHome />);
    await act(async () => { await services.parcels.markReady("p-001", ALL_CHECKS); });
    expect((await screen.findAllByText("Ready for pickup")).length).toBeGreaterThan(0);
    expect(screen.getByText(/Bring your student ID/)).toBeInTheDocument();
  });

  it("removes a collected parcel QR and retains a collected confirmation", async () => {
    await act(async () => { await services.parcels.markReady("p-001", ALL_CHECKS); });
    const ready = await services.pickup.credentialForParcel("p-001");
    expect(ready).not.toBeNull();
    const code = ready!.code;
    const verified = await services.pickup.verify(code);
    expect(verified.ok).toBe(true);
    if (verified.ok) await act(async () => { await services.pickup.confirmHandover({ code, identityConfirmed: true, identityMethod: "student_id_card" }); });
    render(<StudentHome />);
    fireEvent.click(screen.getByRole("button", { name: /JT7788123456/ }));
    expect(screen.getByText("This parcel has already been collected.")).toBeInTheDocument();
    expect(within(document.getElementById("parcel-p-002")!).queryByRole("button", { name: /Show Pickup QR/i })).toBeNull();
  });
});
