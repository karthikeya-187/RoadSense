import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  LoadingIndicator,
  Select,
  StatusIndicator,
  Textarea,
} from "@/components/ui";

describe("Design System UI Components", () => {
  it("renders rectangular Button with variants and supports asChild", async () => {
    const user = userEvent.setup();
    const handleClick = vi.fn();

    render(
      <div>
        <Button onClick={handleClick}>Submit report</Button>
        <Button asChild variant="outline">
          <a href="#details">Read standards</a>
        </Button>
      </div>,
    );

    const button = screen.getByRole("button", { name: "Submit report" });
    expect(button.className).toContain("rounded-[6px]");
    expect(button.className).not.toContain("rounded-full");

    await user.click(button);
    expect(handleClick).toHaveBeenCalledTimes(1);

    const link = screen.getByRole("link", { name: "Read standards" });
    expect(link).toHaveAttribute("href", "#details");
    expect(link.className).toContain("rounded-[6px]");
  });

  it("associates Input labels, hints, and error alerts", async () => {
    const user = userEvent.setup();

    render(
      <Input
        label="Street landmark"
        hint="Nearest intersection or civic building"
        error="Landmark note is required"
        required
      />,
    );

    const input = screen.getByLabelText(/Street landmark/i);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Landmark note is required");
    expect(screen.getByText("Nearest intersection or civic building")).toBeInTheDocument();

    await user.type(input, "Trunk Road");
    expect(input).toHaveValue("Trunk Road");
  });

  it("renders accessible Select with options and selection change", async () => {
    const user = userEvent.setup();

    render(
      <Select
        label="Hazard category"
        defaultValue=""
        placeholder="Choose a category"
        options={[
          { value: "pothole", label: "Pothole" },
          { value: "drainage", label: "Damaged drain cover" },
        ]}
      />,
    );

    const select = screen.getByLabelText("Hazard category");
    await user.selectOptions(select, "pothole");
    expect(select).toHaveValue("pothole");
  });

  it("renders accessible Textarea with label and error feedback", async () => {
    const user = userEvent.setup();

    render(
      <Textarea
        label="Condition notes"
        hint="Describe lane position safely"
        error="Please enter at least 10 characters"
      />,
    );

    const textarea = screen.getByLabelText("Condition notes");
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Please enter at least 10 characters");

    await user.type(textarea, "Westbound lane near culvert");
    expect(textarea).toHaveValue("Westbound lane near culvert");
  });

  it("renders Card sections cleanly", () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Corridor Summary</CardTitle>
          <CardDescription>Verified updates only</CardDescription>
        </CardHeader>
        <CardContent>Details area</CardContent>
        <CardFooter>Footer metadata</CardFooter>
      </Card>,
    );

    expect(screen.getByRole("heading", { name: "Corridor Summary" })).toBeInTheDocument();
    expect(screen.getByText("Verified updates only")).toBeInTheDocument();
    expect(screen.getByText("Details area")).toBeInTheDocument();
    expect(screen.getByText("Footer metadata")).toBeInTheDocument();
  });

  it("renders StatusIndicator with text labels across semantic states", () => {
    render(
      <div>
        <StatusIndicator variant="hazard" label="Reported Hazard" />
        <StatusIndicator variant="pending_verification" label="Pending Verification" />
        <StatusIndicator variant="verified_repair" label="Verified Repair" />
        <StatusIndicator variant="info" label="Under Development" />
      </div>,
    );

    expect(screen.getByText("Reported Hazard")).toBeInTheDocument();
    expect(screen.getByText("Pending Verification")).toBeInTheDocument();
    expect(screen.getByText("Verified Repair")).toBeInTheDocument();
    expect(screen.getByText("Under Development")).toBeInTheDocument();
  });

  it("renders LoadingIndicator with status role", () => {
    render(<LoadingIndicator label="Loading road records" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading road records");
  });

  it("renders EmptyState and ErrorState with retry callback", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    render(
      <div>
        <EmptyState
          title="No submissions yet"
          description="Submitted records will appear here once reporting opens."
        />
        <ErrorState
          title="Unable to load data"
          description="Check network connectivity and retry."
          onRetry={onRetry}
          retryLabel="Reload"
        />
      </div>,
    );

    expect(screen.getByRole("heading", { name: "No submissions yet" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Unable to load data");

    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("uses localized default retry label on ErrorState when retryLabel is omitted", () => {
    const onRetry = vi.fn();

    render(
      <ErrorState title="Network error" description="Connection unavailable." onRetry={onRetry} />,
    );

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
