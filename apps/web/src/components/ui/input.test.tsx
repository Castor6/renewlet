import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Input } from "./input";
import { NumericInput } from "./numeric-input";
import { Textarea } from "./textarea";

describe("form input autocomplete defaults", () => {
  it("disables browser autocomplete by default for text-like inputs and allows explicit overrides", () => {
    render(
      <>
        <Input aria-label="Service" />
        <Input aria-label="Website" type="url" />
        <Input aria-label="Email" type="email" autoComplete="email" />
        <Input aria-label="Attachment" type="file" />
        <Input aria-label="Flag" type="checkbox" />
        <NumericInput aria-label="Price" value="" onRawValueChange={vi.fn()} />
        <Textarea aria-label="Notes" />
        <Textarea aria-label="Address" autoComplete="street-address" />
      </>,
    );

    expect(screen.getByLabelText("Service")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Website")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Email")).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText("Attachment")).not.toHaveAttribute("autocomplete");
    expect(screen.getByLabelText("Flag")).not.toHaveAttribute("autocomplete");
    expect(screen.getByLabelText("Price")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Notes")).toHaveAttribute("autocomplete", "off");
    expect(screen.getByLabelText("Address")).toHaveAttribute("autocomplete", "street-address");
  });
});
