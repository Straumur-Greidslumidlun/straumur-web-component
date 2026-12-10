import { h, Fragment } from "preact";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/preact";

/** Capture store for the AdyenCheckout core config and the Redirect/WeChat elements. */
const A = vi.hoisted(() => {
  const cap: any = { checkout: [], elements: [] };
  class FakeElement {
    kind: string;
    config: any;
    mount = vi.fn();
    submit = vi.fn();
    remove = vi.fn();
    constructor(kind: string, config: any) {
      this.kind = kind;
      this.config = config;
      cap.elements.push(this);
    }
  }
  class FakeRedirect extends FakeElement {
    constructor(_core: unknown, config: any) {
      super("Redirect", config);
    }
  }
  class FakeWeChat extends FakeElement {
    constructor(_core: unknown, config: any) {
      super("WeChat", config);
    }
  }
  return { cap, FakeRedirect, FakeWeChat };
});

vi.mock("@adyen/adyen-web", () => ({
  AdyenCheckout: vi.fn(async (config: any) => {
    A.cap.checkout.push(config);
    return {};
  }),
  CustomCard: class {},
  GooglePay: class {},
  ApplePay: class {},
  Redirect: A.FakeRedirect,
  WeChat: A.FakeWeChat,
}));

import AlipayComponent from "../src/features/alipay/alipay-component";
import WeChatPayComponent, { resolveWeChatPayType } from "../src/features/wechat-pay/wechat-pay-component";
import { usePaymentMethodGroup } from "../src/components/payment-method-group/payment-method-group-context";
import { baseConfig, makePaymentMethods, renderInGroup } from "./helpers/fixtures";
import { PaymentFlow, ResultMessage } from "../src/models/models";

const messageText = (message: ResultMessage | null) =>
  message === null ? "null" : "key" in message ? message.key : message.text;

function Probe() {
  const { paymentInProgress, error } = usePaymentMethodGroup();
  return (
    <Fragment>
      <span data-testid="pip">{String(paymentInProgress)}</span>
      <span data-testid="error">{messageText(error)}</span>
    </Fragment>
  );
}

function makeFlow(overrides: Partial<PaymentFlow> = {}): PaymentFlow {
  return {
    submitPayment: vi.fn(async () => ({
      resultCode: "Pending" as const,
      action: { type: "qrCode", paymentMethodType: "wechatpayQR" },
    })),
    submitAdditionalDetails: vi.fn(),
    ...overrides,
  };
}

const alipayMethods = makePaymentMethods({ paymentMethods: { paymentMethods: [{ type: "alipay", name: "Alipay" }] } });
const weChatMethods = makePaymentMethods({
  paymentMethods: { paymentMethods: [{ type: "wechatpayQR", name: "WeChat Pay" }] },
});

describe("AlipayComponent / WeChatPayComponent", () => {
  beforeEach(() => {
    A.cap.checkout.length = 0;
    A.cap.elements.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders nothing when the method is unavailable", () => {
    const { container } = renderInGroup(
      <Fragment>
        <AlipayComponent configuration={baseConfig()} paymentMethods={alipayMethods} />
        <WeChatPayComponent configuration={baseConfig()} paymentMethods={weChatMethods} />
      </Fragment>
    );

    expect(container.querySelector(".straumur__payment-method-item")).toBeNull();
  });

  it("renders a radio row when the method is one of several standard options", () => {
    const { container } = renderInGroup(
      <AlipayComponent configuration={baseConfig()} paymentMethods={alipayMethods} />,
      { hasAlipay: true }
    );

    expect(container.querySelector(".straumur__payment-method-item")).toBeTruthy();
    expect(container.querySelector(".straumur__adyen-action-instant-card")).toBeNull();
  });

  it("renders its own one-click card (no radio) when listed in instantPayments", () => {
    const { container } = renderInGroup(
      <Fragment>
        <AlipayComponent configuration={baseConfig({ instantPayments: ["alipay"] })} paymentMethods={alipayMethods} />
        <WeChatPayComponent
          configuration={baseConfig({ instantPayments: ["wechatpay"] })}
          paymentMethods={weChatMethods}
        />
      </Fragment>,
      { hasAlipay: true, hasWeChatPay: true, hasCard: true }
    );

    expect(container.querySelector(".straumur__payment-method-item")).toBeNull();
    expect(container.querySelector("input[type=radio]")).toBeNull();
    expect(container.querySelectorAll(".straumur__adyen-action-instant-card")).toHaveLength(2);
    expect(screen.getByText("Continue to Alipay")).toBeTruthy();
    expect(screen.getByText("Pay with WeChat Pay")).toBeTruthy();
  });

  it("makes an instant method the active one when the shopper pays from its card", async () => {
    function Active() {
      const { activePaymentMethod } = usePaymentMethodGroup();
      return <span data-testid="active">{String(activePaymentMethod)}</span>;
    }
    renderInGroup(
      <Fragment>
        <AlipayComponent
          configuration={baseConfig({ instantPayments: ["alipay"], paymentFlow: makeFlow() })}
          paymentMethods={alipayMethods}
        />
        <Active />
      </Fragment>,
      { hasAlipay: true, hasCard: true, initialValue: "card" }
    );

    fireEvent.click(screen.getByText("Continue to Alipay"));

    await waitFor(() => expect(screen.getByTestId("active").textContent).toBe("alipay"));
  });

  it("mounts Adyen's element when the row renders but submits only on click", async () => {
    // Adyen requests the checkoutAttemptId on mount and reads it on submit; mounting on click sent its
    // "fetch-checkoutAttemptId-failed" placeholder to /payments.
    renderInGroup(<AlipayComponent configuration={baseConfig()} paymentMethods={alipayMethods} />, {
      hasAlipay: true,
      isSolePaymentMethod: true,
      initialValue: "alipay",
    });

    await waitFor(() => expect(A.cap.elements).toHaveLength(1));
    expect(A.cap.checkout).toHaveLength(1);
    expect(A.cap.elements[0].mount).toHaveBeenCalled();
    expect(A.cap.elements[0].submit).not.toHaveBeenCalled();
  });

  it("reports a failed Adyen initialization when the shopper pays", async () => {
    const adyen = await import("@adyen/adyen-web");
    vi.mocked(adyen.AdyenCheckout).mockRejectedValueOnce(new Error("init failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onPaymentFailed = vi.fn();
    renderInGroup(
      <Fragment>
        <AlipayComponent
          configuration={baseConfig({ paymentFlow: makeFlow(), onPaymentFailed })}
          paymentMethods={alipayMethods}
        />
        <Probe />
      </Fragment>,
      { hasAlipay: true, isSolePaymentMethod: true, initialValue: "alipay" }
    );

    fireEvent.click(screen.getByText("Continue to Alipay"));

    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("error.failedToInitializePaymentMethods"));
    expect(onPaymentFailed).toHaveBeenCalledWith({ resultCode: "Error" });
    expect(screen.getByTestId("pip").textContent).toBe("false");
  });

  it("submits Alipay through Adyen's Redirect element", async () => {
    const flow = makeFlow({
      submitPayment: vi.fn(async () => ({
        resultCode: "RedirectShopper" as const,
        action: { type: "redirect", url: "https://alipay.example" },
      })),
    });
    renderInGroup(
      <AlipayComponent configuration={baseConfig({ paymentFlow: flow })} paymentMethods={alipayMethods} />,
      { hasAlipay: true, isSolePaymentMethod: true, initialValue: "alipay" }
    );

    fireEvent.click(screen.getByText("Continue to Alipay"));

    await waitFor(() => expect(A.cap.elements[0]?.submit).toHaveBeenCalled());
    const element = A.cap.elements[0];
    expect(A.cap.elements).toHaveLength(1);
    expect(element.kind).toBe("Redirect");
    expect(element.config).toMatchObject({ type: "alipay", showPayButton: false });
    expect(element.mount).toHaveBeenCalled();

    // Adyen formats the data and calls onSubmit; we post it and hand the action back to Adyen.
    const actions = { resolve: vi.fn(), reject: vi.fn() };
    await element.config.onSubmit({ data: { paymentMethod: { type: "alipay" } } }, element, actions);
    expect(flow.submitPayment).toHaveBeenCalledWith({ paymentMethod: { type: "alipay" } });
    expect(actions.resolve).toHaveBeenCalledWith({
      resultCode: "RedirectShopper",
      action: { type: "redirect", url: "https://alipay.example" },
    });
  });

  it("does not submit when beforeSubmit refuses, and releases the lock", async () => {
    const flow = makeFlow({ beforeSubmit: vi.fn(async () => false) });
    renderInGroup(
      <Fragment>
        <AlipayComponent configuration={baseConfig({ paymentFlow: flow })} paymentMethods={alipayMethods} />
        <Probe />
      </Fragment>,
      { hasAlipay: true, isSolePaymentMethod: true, initialValue: "alipay" }
    );

    fireEvent.click(screen.getByText("Continue to Alipay"));

    await waitFor(() => expect(flow.beforeSubmit).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("pip").textContent).toBe("false"));
    expect(A.cap.elements[0].submit).not.toHaveBeenCalled();
  });

  it("shows WeChat Pay's QR code in place and hides our button once it has loaded", async () => {
    renderInGroup(
      <WeChatPayComponent configuration={baseConfig({ paymentFlow: makeFlow() })} paymentMethods={weChatMethods} />,
      { hasWeChatPay: true, isSolePaymentMethod: true, initialValue: "wechatpay" }
    );

    fireEvent.click(screen.getByText("Pay with WeChat Pay"));

    await waitFor(() => expect(A.cap.elements).toHaveLength(1));
    expect(A.cap.elements[0].kind).toBe("WeChat");
    expect(A.cap.elements[0].config.type).toBe("wechatpayQR");

    act(() => {
      A.cap.checkout[0].onActionHandled({ componentType: "wechatpayQR", actionDescription: "qr-code-loaded" });
    });

    await waitFor(() => expect(screen.queryByText("Pay with WeChat Pay")).toBeNull());
  });

  it("reports an expired QR code as a failed payment", async () => {
    const onPaymentFailed = vi.fn();
    renderInGroup(
      <Fragment>
        <WeChatPayComponent
          configuration={baseConfig({ paymentFlow: makeFlow(), onPaymentFailed })}
          paymentMethods={weChatMethods}
        />
        <Probe />
      </Fragment>,
      { hasWeChatPay: true, isSolePaymentMethod: true, initialValue: "wechatpay" }
    );

    fireEvent.click(screen.getByText("Pay with WeChat Pay"));
    await waitFor(() => expect(A.cap.checkout).toHaveLength(1));

    act(() => {
      A.cap.checkout[0].onError({ name: "ERROR", message: "Payment Expired" });
    });

    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("error.paymentExpired"));
    expect(onPaymentFailed).toHaveBeenCalledWith({ resultCode: "Error" });
    expect(screen.getByTestId("pip").textContent).toBe("false");
  });

  it("shows the generic failure for any other Adyen error, without notifying the host", async () => {
    const onPaymentFailed = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderInGroup(
      <Fragment>
        <WeChatPayComponent
          configuration={baseConfig({ paymentFlow: makeFlow(), onPaymentFailed })}
          paymentMethods={weChatMethods}
        />
        <Probe />
      </Fragment>,
      { hasWeChatPay: true, isSolePaymentMethod: true, initialValue: "wechatpay" }
    );

    fireEvent.click(screen.getByText("Pay with WeChat Pay"));
    await waitFor(() => expect(A.cap.checkout).toHaveLength(1));

    act(() => {
      A.cap.checkout[0].onError({ name: "NETWORK_ERROR", message: "boom" });
    });

    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("error.unknownError"));
    expect(onPaymentFailed).not.toHaveBeenCalled();
  });
});

describe("resolveWeChatPayType", () => {
  const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148";

  it("shows the QR code on desktop", () => {
    expect(resolveWeChatPayType(["wechatpayQR", "wechatpayWeb"], desktop)).toBe("wechatpayQR");
  });

  it("redirects to the WeChat app on mobile", () => {
    expect(resolveWeChatPayType(["wechatpayQR", "wechatpayWeb"], iphone)).toBe("wechatpayWeb");
  });

  it("falls back to the variant the merchant has", () => {
    expect(resolveWeChatPayType(["wechatpayQR"], iphone)).toBe("wechatpayQR");
    expect(resolveWeChatPayType(["wechatpayWeb"], desktop)).toBe("wechatpayWeb");
  });
});
