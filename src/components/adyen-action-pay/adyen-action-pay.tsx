import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  ActionHandledReturnObject,
  AdyenCheckout,
  AdyenCheckoutError,
  ICore,
  Redirect,
  UIElement,
  UIElementProps,
  WeChat,
} from "@adyen/adyen-web";
import "./adyen-action-pay.css";
import { usePaymentMethodGroup } from "../payment-method-group/payment-method-group-context";
import { StraumurCheckoutConfiguration } from "../../models/models";
import { SuccessResponse } from "../../services/models";
import { createAdyenErrorHandler, createAdyenPaymentHandlers } from "../shared/create-adyen-handlers";
import { runBeforeSubmit } from "../shared/before-submit-click";
import { ProcessingOverlay } from "../shared/processing-overlay";
import { useAdyenLocaleReinit } from "../../utils/custom-hooks/use-adyen-locale-reinit";
import { useResolvedTheme } from "../../utils/custom-hooks/use-resolved-theme";

/** The Straumur method this row pays with, as logged and as used in the payment-method group. */
export type AdyenActionMethod = "alipay" | "wechatpay";

/**
 * The Adyen variant submitted on /payments. "wechatpayQR" is drawn by Adyen's WeChat element (QR code in
 * place, polled by Adyen until paid or expired); the others are redirects.
 */
export type AdyenActionType = "alipay" | "wechatpayQR" | "wechatpayWeb";

interface AdyenActionPayProps {
  method: AdyenActionMethod;
  adyenType: AdyenActionType;
  buttonLabel: string;
  configuration: StraumurCheckoutConfiguration;
  paymentMethods: SuccessResponse;
}

// QRLoader raises this (as an AdyenCheckoutError message) when its countdown runs out. It stops polling
// and shows Adyen's own error state; nothing else reports the outcome.
const PAYMENT_EXPIRED = "Payment Expired";

/**
 * Our pay button for a method whose whole flow is an Adyen action: Alipay (redirect), WeChat Pay on
 * mobile (redirect) and WeChat Pay on desktop (QR code). Adyen does the work — the element formats the /payments
 * data, consumes the returned action (navigates, or renders the QR in this row and polls) and submits the
 * QR result through onAdditionalDetails. This component only gates the click and owns the styling.
 *
 * The Adyen core and element are built and mounted when the row renders, not on click. Adyen fetches the
 * payment's checkoutAttemptId when an element is mounted and reads it synchronously on submit; mounting on
 * click and submitting straight away sent its "fetch-checkoutAttemptId-failed" placeholder instead. The
 * element renders nothing until an action arrives (showPayButton is off).
 */
function AdyenActionPay({
  method,
  adyenType,
  buttonLabel,
  configuration,
  paymentMethods,
}: AdyenActionPayProps): h.JSX.Element {
  const {
    handleSuccess,
    handleError,
    setThreeDSecureActive,
    threeDSecureActive,
    paymentInProgress,
    setPaymentInProgress,
    tryStartPayment,
    paymentProcessing,
    setPaymentProcessing,
    activePaymentMethod,
    setActivePaymentMethod,
    isSolePaymentMethod,
  } = usePaymentMethodGroup();
  const { logger } = configuration;
  const resolvedTheme = useResolvedTheme(configuration.theme);
  const mountRef = useRef<HTMLDivElement>(null);
  const elementRef = useRef<UIElement<UIElementProps>>();
  // Resolves to the mounted element, or undefined when Adyen could not be initialized.
  const readyRef = useRef<Promise<UIElement<UIElementProps> | undefined>>();
  const initGenerationRef = useRef(0);
  const [qrCodeShown, setQrCodeShown] = useState(false);
  const [ready, setReady] = useState(false);

  const handlers = createAdyenPaymentHandlers({
    configuration,
    handleSuccess,
    handleError,
    setThreeDSecureActive,
    setPaymentInProgress,
    setPaymentProcessing,
    paymentMethod: method,
  });

  const handleAdyenError = createAdyenErrorHandler(handleError, method, logger);

  function release(): void {
    setPaymentProcessing(false);
    setPaymentInProgress(false);
  }

  function handleOnError(error: AdyenCheckoutError, element?: UIElement<UIElementProps>): void {
    if (error?.message === PAYMENT_EXPIRED) {
      // The shopper never paid. Adyen has stopped polling and won't call onPaymentFailed, so report it
      // ourselves — Hosted Checkout's "Try again" hangs off the host callback.
      logger.log("payment.expired", { paymentMethod: method });
      handleError({ key: "error.paymentExpired" });
      configuration.onPaymentFailed?.({ resultCode: "Error" });
      release();

      return;
    }

    handleAdyenError(error, element);
  }

  function handleActionHandled(data: ActionHandledReturnObject): void {
    handlers.handleActionHandled(data);

    // The QR code is what the shopper acts on now: lift the overlay and hide our button.
    if (data.actionDescription === "qr-code-loaded") {
      setPaymentProcessing(false);
      setQrCodeShown(true);
      logger.log("payment.qrCodeShown", { paymentMethod: method });
    }
  }

  // Adyen keeps the callbacks it was built with; route them through a ref so they always see this
  // render's handlers.
  const callbacksRef = useRef({ handlers, handleOnError, handleActionHandled });
  callbacksRef.current = { handlers, handleOnError, handleActionHandled };

  function createElement(core: ICore): UIElement<UIElementProps> {
    const elementConfiguration = {
      type: adyenType,
      showPayButton: false,
      onSubmit: (...args: Parameters<typeof handlers.handleOnSubmit>) =>
        callbacksRef.current.handlers.handleOnSubmit(...args),
    };

    return adyenType === "wechatpayQR"
      ? new WeChat(core, elementConfiguration)
      : new Redirect(core, elementConfiguration);
  }

  async function build(generation: number): Promise<UIElement<UIElementProps> | undefined> {
    let core: ICore;
    try {
      core = await AdyenCheckout({
        // Alipay/WeChat Pay are Adyen methods, so the backend returned a clientKey with them.
        clientKey: paymentMethods.clientKey!,
        environment: configuration.environment,
        locale: configuration.locale,
        countryCode: configuration.countryCode,
        paymentMethodsResponse: paymentMethods.paymentMethods,
        amount: {
          value: paymentMethods.minorUnitsAmount,
          currency: paymentMethods.currency,
        },
        onError: (error, element) => callbacksRef.current.handleOnError(error, element),
        onAdditionalDetails: (...args) => callbacksRef.current.handlers.handleOnSubmitAdditionalData(...args),
        onPaymentCompleted: (...args) => callbacksRef.current.handlers.handlePaymentCompleted(...args),
        onPaymentFailed: (...args) => callbacksRef.current.handlers.handlePaymentFailed(...args),
        onActionHandled: (data) => callbacksRef.current.handleActionHandled(data),
      });
    } catch (error) {
      if (generation === initGenerationRef.current) {
        console.error(`[StraumurCheckout] ${method} initialization failed:`, error);
        logger.log("error.init", { paymentMethod: method });
      }

      return undefined;
    }

    if (generation !== initGenerationRef.current || !mountRef.current) {
      return undefined;
    }

    const element = createElement(core);
    elementRef.current = element;
    // Mounting starts Adyen's checkoutAttemptId request; the action (redirect form or QR code) later
    // renders here too.
    element.mount(mountRef.current);
    setReady(true);

    return element;
  }

  function initialize(): void {
    const generation = ++initGenerationRef.current;
    markBuilt();
    elementRef.current?.remove();
    elementRef.current = undefined;
    setReady(false);
    setQrCodeShown(false);
    readyRef.current = build(generation);
  }

  const { markBuilt } = useAdyenLocaleReinit({
    configuration,
    resolvedTheme,
    ready,
    busy: paymentInProgress || threeDSecureActive,
    reinitialize: initialize,
  });

  useEffect(() => {
    initialize();

    return () => {
      initGenerationRef.current += 1;
      elementRef.current?.remove();
      elementRef.current = undefined;
    };
    // Built once per mount; a new configuration rebuilds through useAdyenLocaleReinit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function pay(): Promise<void> {
    logger.log("ui.payClicked", { paymentMethod: method });

    if (!tryStartPayment()) {
      logger.log("payment.submitBlocked", { paymentMethod: method, reason: "locked" });

      return;
    }

    let allowed: boolean;
    let threw = false;
    try {
      allowed = await runBeforeSubmit(configuration.paymentFlow);
    } catch (error) {
      // A throwing host gate is a host bug; treat it as "not now".
      console.error("[StraumurCheckout] onBeforeSubmit threw:", error);
      allowed = false;
      threw = true;
    }
    logger.log("payment.beforeSubmit", { paymentMethod: method, allowed, threw });

    if (!allowed) {
      setPaymentInProgress(false);

      return;
    }

    // Paying from a one-click card (no radio): make this the active method, like an express wallet does on
    // submit, so the processing overlay shows here and the card form closes.
    if (activePaymentMethod !== method) {
      setActivePaymentMethod(method);
    }

    const element = await readyRef.current;
    if (!element) {
      handleError({ key: "error.failedToInitializePaymentMethods" });
      configuration.onPaymentFailed?.({ resultCode: "Error" });
      release();

      return;
    }

    element.submit();
  }

  const isThisMethod = isSolePaymentMethod || activePaymentMethod === method;
  const showProcessing = paymentProcessing && isThisMethod;

  return (
    <div className="straumur__adyen-action-pay straumur__processing-host">
      <div ref={mountRef} className="straumur__adyen-action-pay__action" />
      {!qrCodeShown && (
        <button
          className="straumur__adyen-action-pay__submit-button"
          disabled={paymentInProgress}
          onClick={() => void pay()}
        >
          {buttonLabel}
        </button>
      )}
      <ProcessingOverlay visible={showProcessing} compact />
    </div>
  );
}

export default AdyenActionPay;
