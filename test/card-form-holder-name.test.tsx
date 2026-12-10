import { h } from "preact";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, fireEvent } from "@testing-library/preact";

/** Capture store for the Adyen callbacks CardForm wires up. */
const A = vi.hoisted(() => {
  const cap: any = { checkout: [], card: [], instances: [] };
  class FakeCustomCard {
    mount = vi.fn();
    remove = vi.fn();
    unmount = vi.fn();
    submit = vi.fn();
    isValid = true;
    dualBrandingChangeHandler = vi.fn();
    constructor(_core: unknown, opts: any) {
      cap.card.push(opts);
      cap.instances.push(this);
      opts.onConfigSuccess?.();
    }
  }
  return { cap, FakeCustomCard };
});

vi.mock("@adyen/adyen-web", () => ({
  AdyenCheckout: vi.fn(async (config: any) => {
    A.cap.checkout.push(config);
    return {};
  }),
  CustomCard: A.FakeCustomCard,
  GooglePay: class {},
  ApplePay: class {},
}));

vi.mock("../src/adapter/straumur-adapter", () => ({
  getPaymentMethods: vi.fn(),
  createPaymentRequest: vi.fn(),
  createDetailsRequest: vi.fn(),
  postDisableTokenRequest: vi.fn(),
}));

import CardForm from "../src/components/card-form/card-form";
import { PaymentMethodGroupContext } from "../src/components/payment-method-group/payment-method-group-context";
import { I18nProvider } from "../src/localizations/i18n-context";
import { I18nService } from "../src/localizations/i18n-service";
import { createPaymentRequest } from "../src/adapter/straumur-adapter";
import { SuccessResponse } from "../src/services/models";
import { baseConfig, makePaymentMethods, scheme } from "./helpers/fixtures";

const createPayment = vi.mocked(createPaymentRequest);

async function setup(overrides: Partial<SuccessResponse> = {}, config = baseConfig()) {
  const paymentMethods = makePaymentMethods({
    paymentMethods: { paymentMethods: [scheme(["visa", "mc"])] },
    ...overrides,
  });

  render(
    <I18nProvider i18nService={new I18nService("en-US")}>
      <PaymentMethodGroupContext
        initialValue="card"
        isSolePaymentMethod={true}
        hasCard={true}
        hasGooglePay={false}
        hasApplePay={false}
        hasKortalan={false}
        hasStoredPaymentMethods={false}
      >
        <CardForm configuration={config} paymentMethods={paymentMethods} onBrandHidden={() => {}} />
      </PaymentMethodGroupContext>
    </I18nProvider>
  );
  await waitFor(() => expect(A.cap.card.length).toBeGreaterThan(0));
  // Let the card's "initialized" state render, so its activation effect has run before a test acts.
  await act(async () => {});

  return { checkout: A.cap.checkout[0], card: A.cap.card[0], instance: A.cap.instances[0] };
}

const nameInput = () => screen.queryByRole("textbox", { name: /Cardholder name/ });
const payButton = () => screen.getByRole("button", { name: "ISK 10" }) as HTMLButtonElement;
const actions = () => ({ resolve: vi.fn(), reject: vi.fn() });
const submitState = { data: { paymentMethod: { type: "scheme" } } };

beforeEach(() => {
  A.cap.checkout.length = 0;
  A.cap.card.length = 0;
  A.cap.instances.length = 0;
  createPayment.mockReset();
  createPayment.mockResolvedValue({ ok: true, json: async () => ({ resultCode: "Authorised", action: null }) } as any);
});

describe("CardForm cardholder name", () => {
  it("is not shown when the session does not ask for it", async () => {
    await setup();

    expect(nameInput()).toBeNull();
  });

  it("is shown as optional, prefilled with the merchant's name", async () => {
    await setup({ shopperFields: { holderName: { requirement: "optional", value: "Jon Jonsson" } } });

    expect((screen.getByLabelText("Cardholder name (optional)") as HTMLInputElement).value).toBe("Jon Jonsson");
  });

  it("sends the trimmed name the shopper typed with the card", async () => {
    const { checkout } = await setup({ shopperFields: { holderName: { requirement: "optional" } } });

    fireEvent.input(nameInput()!, { target: { value: "  Anna Sigurdardottir  " } });
    await act(async () => {
      await checkout.onSubmit(submitState, {}, actions());
    });

    expect(createPayment).toHaveBeenCalledWith(
      "test",
      expect.objectContaining({ paymentMethod: { type: "scheme", holderName: "Anna Sigurdardottir" } })
    );
  });

  it("sends no name when the field is hidden, even with a merchant name (the backend adds that one)", async () => {
    const { checkout } = await setup({
      shopperFields: { holderName: { requirement: "hidden", value: "Jon Jonsson" } },
    });

    await act(async () => {
      await checkout.onSubmit(submitState, {}, actions());
    });

    expect(createPayment).toHaveBeenCalledWith("test", expect.objectContaining({ paymentMethod: { type: "scheme" } }));
  });

  it("sends no name when an optional field is left empty", async () => {
    const { checkout } = await setup({ shopperFields: { holderName: { requirement: "optional" } } });

    await act(async () => {
      await checkout.onSubmit(submitState, {}, actions());
    });

    expect(createPayment).toHaveBeenCalledWith("test", expect.objectContaining({ paymentMethod: { type: "scheme" } }));
  });

  it("keeps the pay button disabled until a required name is filled in, even with valid card fields", async () => {
    const onCardValidityChanged = vi.fn();
    const { card } = await setup(
      { shopperFields: { holderName: { requirement: "required" } } },
      baseConfig({ onCardValidityChanged })
    );
    // The card reports "active, not yet valid" once initialized; act only after that.
    await waitFor(() => expect(onCardValidityChanged).toHaveBeenCalledWith(false, true));

    act(() => card.onChange({ isValid: true }));
    expect(payButton().disabled).toBe(true);
    expect(onCardValidityChanged).not.toHaveBeenCalledWith(true, true);

    fireEvent.input(screen.getByLabelText("Cardholder name"), { target: { value: "Jon" } });

    expect(payButton().disabled).toBe(false);
    expect(onCardValidityChanged).toHaveBeenLastCalledWith(true, true);
  });

  it("blocks a submit through Enter and shows an error while a required name is empty", async () => {
    const { card, instance } = await setup({ shopperFields: { holderName: { requirement: "required" } } });

    await act(async () => {
      card.onEnterKeyPressed();
    });

    expect((await screen.findByRole("alert")).textContent).toBe("Enter the name on the card");
    expect(instance.submit).not.toHaveBeenCalled();
  });

  it("is ready at once when a required name was prefilled by the merchant", async () => {
    const { card } = await setup({ shopperFields: { holderName: { requirement: "required", value: "Jon Jonsson" } } });

    act(() => card.onChange({ isValid: true }));

    expect(payButton().disabled).toBe(false);
  });
});
