import { h } from "preact";
import { StraumurCheckoutConfiguration } from "../models/models";
import { SuccessResponse } from "../services/models";
import CardComponent from "./card/card-component";
import GooglePayComponent from "./google-pay/google-pay-component";
import ApplePayComponent from "./apple-pay/apple-pay-component";
import KortalanComponent from "./kortalan/kortalan-component";
import AlipayComponent from "./alipay/alipay-component";
import WeChatPayComponent from "./wechat-pay/wechat-pay-component";
import StoredCardContainerComponent from "./stored-card/stored-card-container-component";
import PaymentMethodGroup from "../components/payment-method-group/payment-method-group";
import ResultComponent from "./result-component/result-component";
import PaymentMethodsWrapper from "./payment-methods-wrapper/payment-methods-wrapper";
import InstantPaymentsComponent from "./instantPayments/instant-payments-component";
import { OpenDefaultPaymentMethod, PaymentMethod, PaymentMethodOrder } from "../models/constants";
import { resolvePaymentMethodOrder } from "../utils/payment-method-order";
import { SubmitApi } from "../components/payment-method-group/payment-method-group-context";

interface StraumurCheckoutContainerProps {
  configuration: StraumurCheckoutConfiguration;
  paymentMethods: SuccessResponse;
  onSubmitApiReady?: (api: SubmitApi) => void;
}

/** Alipay / WeChat Pay availability (kept out of the positional args so existing callers are unaffected). */
export interface ListOnlyMethods {
  hasAlipay?: boolean;
  hasWeChatPay?: boolean;
}

export function determineInitialState(
  hasCard: boolean,
  hasGooglePay: boolean,
  hasApplePay: boolean,
  hasKortalan: boolean,
  storedCount: number,
  instantPayments: StraumurCheckoutConfiguration["instantPayments"],
  openDefaultPaymentMethod?: OpenDefaultPaymentMethod,
  { hasAlipay = false, hasWeChatPay = false }: ListOnlyMethods = {}
): { initialPaymentMethod: PaymentMethod | null; isSolePaymentMethod: boolean } {
  const gpayInStandard = hasGooglePay && !instantPayments?.some((x) => x === "googlepay");
  const apayInStandard = hasApplePay && !instantPayments?.some((x) => x === "applepay");
  // Kortalán in instantPayments renders as its own one-click card, not a radio row, so like an instant
  // wallet it is not a standard option.
  const kortalanInStandard = hasKortalan && !instantPayments?.some((x) => x === "kortalan");
  // Same for Alipay / WeChat Pay: in instantPayments they render as their own card.
  const alipayInStandard = hasAlipay && !instantPayments?.some((x) => x === "alipay");
  const weChatPayInStandard = hasWeChatPay && !instantPayments?.some((x) => x === "wechatpay");

  const totalOptions =
    storedCount +
    (hasCard ? 1 : 0) +
    (gpayInStandard ? 1 : 0) +
    (apayInStandard ? 1 : 0) +
    (kortalanInStandard ? 1 : 0) +
    (alipayInStandard ? 1 : 0) +
    (weChatPayInStandard ? 1 : 0);

  // Exactly one option: auto-select it and hide the chooser (sole mode).
  if (totalOptions === 1) {
    if (storedCount === 1) return { initialPaymentMethod: "storedcard", isSolePaymentMethod: true };
    if (hasCard) return { initialPaymentMethod: "card", isSolePaymentMethod: true };
    if (gpayInStandard) return { initialPaymentMethod: "googlepay", isSolePaymentMethod: true };
    if (apayInStandard) return { initialPaymentMethod: "applepay", isSolePaymentMethod: true };
    if (kortalanInStandard) return { initialPaymentMethod: "kortalan", isSolePaymentMethod: true };
    if (alipayInStandard) return { initialPaymentMethod: "alipay", isSolePaymentMethod: true };
    if (weChatPayInStandard) return { initialPaymentMethod: "wechatpay", isSolePaymentMethod: true };
    return { initialPaymentMethod: null, isSolePaymentMethod: false };
  }

  // More than one (or zero) options: pre-open the requested method only if it's available. If it
  // isn't (a wallet moved to instantPayments, or no saved cards), leave the chooser collapsed — the
  // same as when no option is given. Never fall back to opening a different method.
  if (openDefaultPaymentMethod === "card" && hasCard)
    return { initialPaymentMethod: "card", isSolePaymentMethod: false };
  if (openDefaultPaymentMethod === "googlepay" && gpayInStandard)
    return { initialPaymentMethod: "googlepay", isSolePaymentMethod: false };
  if (openDefaultPaymentMethod === "applepay" && apayInStandard)
    return { initialPaymentMethod: "applepay", isSolePaymentMethod: false };
  if (openDefaultPaymentMethod === "firstStoredCard" && storedCount > 0)
    return { initialPaymentMethod: "storedcard", isSolePaymentMethod: false };

  return { initialPaymentMethod: null, isSolePaymentMethod: false };
}

function StraumurCheckoutContainer({
  configuration,
  paymentMethods,
  onSubmitApiReady,
}: StraumurCheckoutContainerProps): h.JSX.Element {
  const methods = paymentMethods.paymentMethods.paymentMethods ?? [];
  const stored = paymentMethods.paymentMethods.storedPaymentMethods ?? [];

  const isAllowed = (method: PaymentMethod): boolean =>
    !configuration.allowedPaymentMethods || configuration.allowedPaymentMethods.includes(method);

  const hasCard = methods.some((x) => x.type === "scheme") && isAllowed("card");
  const hasGooglePay = methods.some((x) => x.type === "googlepay") && isAllowed("googlepay");
  const hasApplePay = methods.some((x) => x.type === "applepay") && isAllowed("applepay");
  const hasKortalan = methods.some((x) => x.type === "kortalan") && isAllowed("kortalan");
  const hasAlipay = methods.some((x) => x.type === "alipay") && isAllowed("alipay");
  // Adyen lists WeChat Pay per channel: wechatpayQR (desktop QR) and/or wechatpayWeb (mobile redirect).
  // One row either way; the component picks the variant.
  const hasWeChatPay =
    methods.some((x) => x.type === "wechatpayQR" || x.type === "wechatpayWeb") && isAllowed("wechatpay");
  const storedCount = isAllowed("storedcard") ? stored.length : 0;
  const hasStoredPaymentMethods = storedCount > 0;

  const { initialPaymentMethod, isSolePaymentMethod } = determineInitialState(
    hasCard,
    hasGooglePay,
    hasApplePay,
    hasKortalan,
    storedCount,
    configuration.instantPayments,
    configuration.openDefaultPaymentMethod,
    { hasAlipay, hasWeChatPay }
  );

  // Opening "firstStoredCard" resolves to the storedcard method above; seed the specific card id
  // (the first saved card) so exactly that stored-card row opens. Sole mode needs no id — the lone
  // stored card matches on the method alone.
  const initialStoredPaymentMethodId =
    initialPaymentMethod === "storedcard" && !isSolePaymentMethod ? (stored[0]?.id ?? null) : null;

  // Each component self-guards on availability and instant-vs-standalone; the order only controls
  // which slot renders where. A wallet in instantPayments returns null from its standalone slot;
  // Kortalán in instantPayments renders its one-click card in its own "kortalan" slot.
  const componentsBySlot: Record<PaymentMethodOrder, h.JSX.Element> = {
    instantpayments: (
      <InstantPaymentsComponent key="instantpayments" configuration={configuration} paymentMethods={paymentMethods} />
    ),
    storedcard: (
      <StoredCardContainerComponent key="storedcard" configuration={configuration} paymentMethods={paymentMethods} />
    ),
    card: <CardComponent key="card" configuration={configuration} paymentMethods={paymentMethods} />,
    kortalan: <KortalanComponent key="kortalan" configuration={configuration} paymentMethods={paymentMethods} />,
    googlepay: <GooglePayComponent key="googlepay" configuration={configuration} paymentMethods={paymentMethods} />,
    applepay: <ApplePayComponent key="applepay" configuration={configuration} paymentMethods={paymentMethods} />,
    alipay: <AlipayComponent key="alipay" configuration={configuration} paymentMethods={paymentMethods} />,
    wechatpay: <WeChatPayComponent key="wechatpay" configuration={configuration} paymentMethods={paymentMethods} />,
  };

  const order = resolvePaymentMethodOrder(configuration.orderPaymentMethods);

  return (
    <PaymentMethodGroup
      initialValue={initialPaymentMethod}
      initialStoredPaymentMethodId={initialStoredPaymentMethodId}
      isSolePaymentMethod={isSolePaymentMethod}
      hasCard={hasCard}
      hasGooglePay={hasGooglePay}
      hasApplePay={hasApplePay}
      hasKortalan={hasKortalan}
      hasAlipay={hasAlipay}
      hasWeChatPay={hasWeChatPay}
      hasStoredPaymentMethods={hasStoredPaymentMethods}
      onSubmitApiReady={onSubmitApiReady}
    >
      <PaymentMethodsWrapper>{order.map((slot) => componentsBySlot[slot])}</PaymentMethodsWrapper>

      <ResultComponent />
    </PaymentMethodGroup>
  );
}

export default StraumurCheckoutContainer;
