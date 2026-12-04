import { h, Fragment } from "preact";
import { ResultMessage } from "../src/models/models";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, fireEvent } from "@testing-library/preact";

const A = vi.hoisted(() => {
  const cap: any = { checkout: [], card: [] };
  class FakeCustomCard {
    mount = vi.fn();
    remove = vi.fn();
    unmount = vi.fn();
    submit = vi.fn();
    constructor(_core: unknown, opts: any) {
      cap.card.push(opts);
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

import StoredCardContainerComponent from "../src/features/stored-card/stored-card-container-component";
import {
  PaymentMethodGroupContext,
  usePaymentMethodGroup,
} from "../src/components/payment-method-group/payment-method-group-context";
import { I18nProvider } from "../src/localizations/i18n-context";
import { I18nService } from "../src/localizations/i18n-service";
import { createPaymentRequest, postDisableTokenRequest } from "../src/adapter/straumur-adapter";
import { baseConfig, makePaymentMethods, storedCard } from "./helpers/fixtures";

const createPayment = vi.mocked(createPaymentRequest);
const disableToken = vi.mocked(postDisableTokenRequest);

const paymentMethods = makePaymentMethods({
  paymentMethods: { paymentMethods: [], storedPaymentMethods: [storedCard()] },
});

const messageText = (message: ResultMessage | null) =>
  message === null ? String(message) : "key" in message ? message.key : message.text;

function Probe() {
  const { error } = usePaymentMethodGroup();
  return <span data-testid="error">{messageText(error)}</span>;
}

async function setup(config = baseConfig(), methods = paymentMethods) {
  render(
    <I18nProvider i18nService={new I18nService("en-US")}>
      <PaymentMethodGroupContext
        initialValue="storedcard"
        isSolePaymentMethod={true}
        hasCard={false}
        hasGooglePay={false}
        hasApplePay={false}
        hasKortalan={false}
        hasStoredPaymentMethods={true}
      >
        <Probe />
        <StoredCardContainerComponent configuration={config} paymentMethods={methods} />
      </PaymentMethodGroupContext>
    </I18nProvider>
  );
  await waitFor(() => expect(A.cap.card.length).toBeGreaterThan(0));
}

beforeEach(() => {
  A.cap.checkout.length = 0;
  A.cap.card.length = 0;
  createPayment.mockReset();
  disableToken.mockReset();
});

describe("Stored card submit", () => {
  it("includes the storedPaymentMethodId in the payment request", async () => {
    createPayment.mockResolvedValue({ ok: true, json: async () => ({ resultCode: "Authorised" }) } as any);
    await setup();
    const onSubmit = A.cap.card[0].onSubmit;

    await act(async () => {
      await onSubmit({ data: { paymentMethod: { type: "scheme" } } }, {}, { resolve: vi.fn(), reject: vi.fn() });
    });

    expect(createPayment).toHaveBeenCalledWith(
      "test",
      expect.objectContaining({
        sessionId: "s1",
        paymentMethod: expect.objectContaining({ storedPaymentMethodId: "stored-1" }),
      })
    );
  });
});

describe("Stored card submit button visibility", () => {
  it("renders the internal submit button by default", async () => {
    await setup();
    expect(screen.getByText(paymentMethods.formattedAmount)).toBeTruthy();
  });

  it("hides the internal submit button when hideSubmitButton is true", async () => {
    await setup(baseConfig({ hideSubmitButton: true }));
    expect(screen.queryByText(paymentMethods.formattedAmount)).toBeNull();
  });
});

describe("Stored card cardholder name", () => {
  it("shows the name the card was stored with beside its last four digits", async () => {
    await setup(
      baseConfig(),
      makePaymentMethods({
        paymentMethods: { paymentMethods: [], storedPaymentMethods: [storedCard({ holderName: "Jon Jonsson" })] },
      })
    );

    expect(screen.getByText("•••• 1234 · Jon Jonsson")).toBeTruthy();
  });

  it("shows only the last four digits for a card stored without a name", async () => {
    await setup();

    expect(screen.getByText("•••• 1234")).toBeTruthy();
    expect(screen.queryByText(/·/)).toBeNull();
  });
});

describe("Stored card removal", () => {
  it("removes the card from the list on a successful disable-token response", async () => {
    disableToken.mockResolvedValue({ ok: true, json: async () => ({ success: true }) } as any);
    await setup();

    expect(screen.getByText("•••• 1234")).toBeTruthy();

    fireEvent.click(screen.getByText("Remove"));
    await act(async () => {
      fireEvent.click(screen.getByText("Yes, remove"));
    });

    await waitFor(() => expect(screen.queryByText("•••• 1234")).toBeNull());
    expect(disableToken).toHaveBeenCalledWith(
      "test",
      expect.objectContaining({ storedPaymentMethodId: "stored-1", sessionId: "s1" })
    );
  });

  it("shows the failure inline, keeping the card and the checkout, when the disable request is not ok", async () => {
    disableToken.mockResolvedValue({ ok: false, json: async () => ({}) } as any);
    await setup();

    fireEvent.click(screen.getByText("Remove"));
    await act(async () => {
      fireEvent.click(screen.getByText("Yes, remove"));
    });

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Failed to remove stored payment card"));
    expect(screen.getByText("•••• 1234")).toBeTruthy();
    // A failed removal is not a checkout failure: no global error screen.
    expect(screen.getByTestId("error").textContent).toBe("null");
  });

  it("shows the failure inline when the server reports success: false", async () => {
    disableToken.mockResolvedValue({ ok: true, json: async () => ({ success: false }) } as any);
    await setup();

    fireEvent.click(screen.getByText("Remove"));
    await act(async () => {
      fireEvent.click(screen.getByText("Yes, remove"));
    });

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Stored payment card was not removed"));
    expect(screen.getByTestId("error").textContent).toBe("null");
  });

  it("sends one disable request even if Confirm is double-clicked", async () => {
    let respond!: (value: unknown) => void;
    disableToken.mockReturnValue(new Promise((resolve) => (respond = resolve)) as any);
    await setup();

    fireEvent.click(screen.getByText("Remove"));
    await act(async () => {
      fireEvent.click(screen.getByText("Yes, remove"));
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Yes, remove"));
    });

    expect(disableToken).toHaveBeenCalledTimes(1);
    await act(async () => respond({ ok: true, json: async () => ({ success: true }) }));
    await waitFor(() => expect(screen.queryByText("•••• 1234")).toBeNull());
  });
});

describe("Stored card theme", () => {
  it("passes light field styles to the Adyen card by default", async () => {
    await setup();
    expect(A.cap.card[0].styles.base.color).toBe("#00112c");
  });

  it("passes dark field styles to the Adyen card when the theme is dark", async () => {
    await setup(baseConfig({ theme: "dark" }));
    expect(A.cap.card[0].styles.base.color).toBe("#e8edf2");
    expect(A.cap.card[0].styles.placeholder.color).toBe("#aab4bf");
  });
});

describe("Stored card field callbacks", () => {
  it("shows Adyen's CVC error message", async () => {
    await setup();
    const card = A.cap.card[0];

    await act(async () => {
      card.onValidationError([{ fieldType: "encryptedSecurityCode", error: "error-1", errorI18n: "Incomplete code" }]);
    });

    expect(screen.getByText("Incomplete code")).toBeTruthy();
  });

  it("enables the pay button and notifies the host once the CVC is valid", async () => {
    const onCardValidityChanged = vi.fn();
    await setup(baseConfig({ onCardValidityChanged }));
    const card = A.cap.card[0];
    const payButton = screen.getByRole("button", { name: paymentMethods.formattedAmount }) as HTMLButtonElement;
    expect(payButton.disabled).toBe(true);
    await waitFor(() => expect(onCardValidityChanged).toHaveBeenCalledWith(false, true));

    await act(async () => card.onChange({ isValid: true }));

    expect(payButton.disabled).toBe(false);
    expect(onCardValidityChanged).toHaveBeenLastCalledWith(true, true);
  });

  // #56: onAllValid arrives a render before CustomCard.isValid is true; the button must wait for onChange.
  it("keeps the pay button disabled on onAllValid alone, until CustomCard reports isValid", async () => {
    await setup();
    const card = A.cap.card[0];
    const payButton = screen.getByRole("button", { name: paymentMethods.formattedAmount }) as HTMLButtonElement;

    await act(async () => card.onAllValid?.({ allValid: true }));
    expect(payButton.disabled).toBe(true);

    await act(async () => card.onChange({ isValid: true }));
    expect(payButton.disabled).toBe(false);
  });

  it("labels the CVC as optional when the brand's cvcPolicy is optional", async () => {
    await setup();
    const card = A.cap.card[0];

    await act(async () => card.onBrand({ brand: "visa", cvcPolicy: "optional" }));

    expect(screen.getByText("Security code (optional)", { selector: "label" })).toBeTruthy();
  });
});
