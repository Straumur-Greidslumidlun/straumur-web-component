import { h } from "preact";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/preact";

/** Capture store for the wallet configs and the AdyenCheckout core config. */
const A = vi.hoisted(() => {
  const cap: any = { checkout: [], wallet: [] };
  class FakeWallet {
    mount = vi.fn();
    remove = vi.fn();
    constructor(_core: unknown, config: any) {
      cap.wallet.push(config);
    }
    isAvailable() {
      return Promise.resolve();
    }
  }
  return { cap, FakeWallet };
});

vi.mock("@adyen/adyen-web", () => ({
  AdyenCheckout: vi.fn(async (config: any) => {
    A.cap.checkout.push(config);
    return {};
  }),
  CustomCard: class {},
  GooglePay: A.FakeWallet,
  ApplePay: A.FakeWallet,
}));

vi.mock("../src/adapter/straumur-adapter", () => ({
  getPaymentMethods: vi.fn(),
  createPaymentRequest: vi.fn(),
  createDetailsRequest: vi.fn(),
  postDisableTokenRequest: vi.fn(),
}));

import GooglePayButton from "../src/components/google-pay-button/google-pay-button";
import ApplePayButton from "../src/components/apple-pay-button/apple-pay-button";
import { PaymentMethodGroupContext } from "../src/components/payment-method-group/payment-method-group-context";
import { I18nProvider } from "../src/localizations/i18n-context";
import { I18nService } from "../src/localizations/i18n-service";
import { createPaymentRequest } from "../src/adapter/straumur-adapter";
import { AMOUNT_CHANGING_WALLET_OPTIONS } from "../src/components/shared/wallet-shopper-details";
import { WalletShopperDetailsConfiguration } from "../src/models/models";
import { baseConfig, makePaymentMethods, googlePayMethod, applePayMethod } from "./helpers/fixtures";

const createPayment = vi.mocked(createPaymentRequest);

const ALL_FIELDS: WalletShopperDetailsConfiguration = {
  email: "required",
  phoneNumber: "optional",
  billingAddress: "required",
  shippingAddress: "required",
};

const appleEvent = {
  payment: {
    billingContact: { givenName: "Jón", familyName: "Jónsson", addressLines: ["Laugavegur 1"], countryCode: "IS" },
    shippingContact: {
      emailAddress: "shopper@example.com",
      phoneNumber: "+3545551234",
      givenName: "Anna",
      familyName: "Sig",
      addressLines: ["Hamraborg 1"],
      locality: "Kópavogur",
      countryCode: "IS",
    },
  },
};

const googleEvent = {
  email: "shopper@example.com",
  paymentMethodData: {
    info: {
      billingAddress: { name: "Jón Jónsson", address1: "Laugavegur 1", countryCode: "IS", phoneNumber: "+3545551234" },
    },
  },
  shippingAddress: { name: "Anna Sig", address1: "Hamraborg 1", locality: "Kópavogur", countryCode: "IS" },
};

beforeEach(() => {
  A.cap.checkout.length = 0;
  A.cap.wallet.length = 0;
  createPayment.mockReset();
});

const wallets = [
  { name: "ApplePayButton", Comp: ApplePayButton, event: appleEvent, finalStatus: "final" },
  { name: "GooglePayButton", Comp: GooglePayButton, event: googleEvent, finalStatus: "FINAL" },
] as const;

wallets.forEach(({ name, Comp, event, finalStatus }) => {
  describe(`${name} express checkout`, () => {
    async function setup(wallets?: WalletShopperDetailsConfiguration, onPaymentCompleted = vi.fn()) {
      const paymentMethods = makePaymentMethods({
        paymentMethods: { paymentMethods: [googlePayMethod(), applePayMethod()] },
      });
      render(
        <I18nProvider i18nService={new I18nService("en-US")}>
          <PaymentMethodGroupContext
            initialValue={null}
            isSolePaymentMethod={false}
            hasCard={false}
            hasGooglePay={true}
            hasApplePay={true}
            hasKortalan={false}
            hasStoredPaymentMethods={false}
          >
            <Comp
              configuration={baseConfig({ onPaymentCompleted, ...(wallets && { shopperDetails: { wallets } }) })}
              paymentMethods={paymentMethods}
              isInstantPayment={false}
              onUnavailable={() => {}}
            />
          </PaymentMethodGroupContext>
        </I18nProvider>
      );
      await waitFor(() => expect(A.cap.wallet.length).toBeGreaterThan(0));
      return { wallet: A.cap.wallet[0], checkout: A.cap.checkout[0], onPaymentCompleted };
    }

    [undefined, ALL_FIELDS].forEach((fields) => {
      it(`never passes an option that could change the amount (collect: ${fields ? "all" : "none"})`, async () => {
        const { wallet } = await setup(fields);

        for (const option of AMOUNT_CHANGING_WALLET_OPTIONS) {
          expect(wallet).not.toHaveProperty(option);
        }
        expect(wallet.isExpress).toBe(false);
        expect(wallet.totalPriceStatus).toBe(finalStatus);
        expect(wallet.amount).toEqual({ value: 1000, currency: expect.any(String) });
      });
    });

    [undefined, { email: "hidden", phoneNumber: "hidden" } as const].forEach((wallets) => {
      it(`asks nothing and keeps the payment body unchanged (${wallets ? "all hidden" : "not set"})`, async () => {
        createPayment.mockResolvedValue({ ok: true, json: async () => ({ resultCode: "Authorised" }) } as any);
        const { wallet } = await setup(wallets);

        expect(wallet).not.toHaveProperty("onAuthorized");
        expect(wallet).not.toHaveProperty("requiredShippingContactFields");
        expect(wallet).not.toHaveProperty("emailRequired");

        await act(async () => {
          await wallet.onSubmit({ data: { paymentMethod: { type: "x" } } }, {}, { resolve: vi.fn(), reject: vi.fn() });
        });

        expect(createPayment.mock.calls[0][1]).toEqual({ paymentMethod: { type: "x" }, sessionId: "s1" });
      });
    });

    it("sends what the sheet provided with the payment, in Adyen's names, and passes it to onPaymentCompleted", async () => {
      createPayment.mockResolvedValue({ ok: true, json: async () => ({ resultCode: "Authorised" }) } as any);
      const { wallet, checkout, onPaymentCompleted } = await setup({ email: "required", shippingAddress: "optional" });
      const authorizeActions = { resolve: vi.fn(), reject: vi.fn() };

      wallet.onAuthorized({ authorizedEvent: event }, authorizeActions);
      expect(authorizeActions.resolve).toHaveBeenCalled();

      await act(async () => {
        await wallet.onSubmit(
          {
            data: {
              paymentMethod: { type: "x" },
              billingAddress: { street: "adyen-format" },
              deliveryAddress: { street: "adyen-format" },
            },
          },
          {},
          { resolve: vi.fn(), reject: vi.fn() }
        );
      });

      const expectedDetails = {
        shopperEmail: "shopper@example.com",
        deliveryAddress: {
          street: "Hamraborg 1",
          city: "Kópavogur",
          country: "IS",
          firstName: "Anna",
          lastName: "Sig",
        },
      };
      const body = createPayment.mock.calls[0][1];
      // Adyen Web's own address objects are replaced; nothing that was not asked for is sent.
      expect(body).toEqual({ paymentMethod: { type: "x" }, sessionId: "s1", ...expectedDetails });
      expect(body).not.toHaveProperty("amount");

      act(() => checkout.onPaymentCompleted({ resultCode: "Authorised" }));
      expect(onPaymentCompleted).toHaveBeenCalledWith({ resultCode: "Authorised", shopperDetails: expectedDetails });
    });
  });
});
