import { Fragment, h } from "preact";
import { LoadingIndicator } from "../../components/shared/loading-indicator";
import { useEffect, useRef, useState } from "preact/hooks";
import "./stored-card-component.css";
import { useI18n } from "../../localizations/i18n-context";
import { usePaymentMethodGroup } from "../../components/payment-method-group/payment-method-group-context";
import { Tooltip } from "../../components/tooltip/tooltip";
import InfoIcon from "../../assets/icons/info";
import { AdyenCheckout, CustomCard, ICore } from "@adyen/adyen-web";
import { RenderBrandIcons } from "../../utils/renderBrandIcons";
import { StoredCardComponentProps, StoredCardFormError, StoredCardFormErrorField } from "./models";
import WarningIcon from "../../assets/icons/warning";
import PaymentMethodItem from "../../components/payment-method-item/payment-method-item";
import { createAdyenErrorHandler, createAdyenPaymentHandlers } from "../../components/shared/create-adyen-handlers";
import { submitCardWithGate } from "../../components/shared/before-submit-click";
import { useAdyenLocaleReinit } from "../../utils/custom-hooks/use-adyen-locale-reinit";
import { useFocusOnActivate } from "../../utils/custom-hooks/use-focus-on-activate";
import { useResolvedTheme } from "../../utils/custom-hooks/use-resolved-theme";
import { getAdyenFieldStyles } from "../../utils/adyen-field-styles";
import { toResultMessage } from "../../flows/payment-flow";
import { ResultMessage } from "../../models/models";
import { ProcessingOverlay } from "../../components/shared/processing-overlay";
import { createFieldErrorReporter } from "../../logging/field-errors";

function StoredCardComponent({
  configuration,
  paymentMethods,
  storedPaymentMethod,
  onStoredCardRemoved,
}: StoredCardComponentProps): h.JSX.Element | null {
  const storedCardElementRef = useRef<HTMLDivElement>(null);
  const adyenCheckoutRef = useRef<ICore>();
  // See card-form: a superseded init discards itself so overlapping inits never double-mount.
  const initGenerationRef = useRef(0);
  const customCardRef = useRef<CustomCard>();
  const { i18n } = useI18n();
  const [payButtonDisabled, setPayButtonDisabled] = useState<boolean>(true);
  // Last validity reported to the host's onCardValidityChanged (deduplicates Adyen's onChange).
  const reportedValidityRef = useRef(false);
  const [securityCodePolicy, setSecurityCodePolicy] = useState<"hidden" | "optional" | "required">("required");
  const [askConfirmRemoveStoredCard, setAskConfirmRemoveStoredCard] = useState<boolean>(false);
  // Removal is a side action: its failure is shown inline in the confirm box and the checkout stays
  // usable (the global handleError would replace every payment method with a failure screen).
  const [isRemovingStoredCard, setIsRemovingStoredCard] = useState(false);
  const [removeStoredCardError, setRemoveStoredCardError] = useState<ResultMessage | null>(null);
  const [formErrors, setFormErrors] = useState<StoredCardFormError>({
    encryptedSecurityCode: { visible: false },
  });
  const {
    activePaymentMethod,
    setActivePaymentMethod,
    activeStoredPaymentMethodId,
    setActiveStoredPaymentMethodId,
    isStoredCardInitialized,
    updateStoredCardInitialization,
    handleSuccess,
    handleError,
    setThreeDSecureActive,
    threeDSecureActive,
    paymentInProgress,
    setPaymentInProgress,
    tryStartPayment,
    paymentProcessing,
    setPaymentProcessing,
    isSolePaymentMethod,
    registerSubmitHandler,
    unregisterSubmitHandler,
  } = usePaymentMethodGroup();

  // In sole mode there is only one stored card, so being the active payment method is enough.
  // In normal mode both the method and the specific card ID must match.
  const isActive = isSolePaymentMethod
    ? activePaymentMethod === "storedcard"
    : activePaymentMethod === "storedcard" && activeStoredPaymentMethodId === storedPaymentMethod.id;
  const isThisCardInitialized = Boolean(isStoredCardInitialized[storedPaymentMethod.id]);

  const resolvedTheme = useResolvedTheme(configuration.theme);

  async function handleSubmitClick(): Promise<void> {
    await submitCardWithGate(
      configuration.paymentFlow,
      () => customCardRef.current,
      {
        tryStart: tryStartPayment,
        release: () => setPaymentInProgress(false),
      },
      { logger: configuration.logger, paymentMethod: "storedcard" }
    );
  }

  useEffect(() => {
    // Treat the stored card as inactive while a 3DS challenge is showing: it takes over the card
    // container, so a host's external submit button must not stay visible/clickable during it.
    const ready = isActive && isStoredCardInitialized[storedPaymentMethod.id] && !threeDSecureActive;
    if (!ready) {
      // Nothing selected yet, a different method is active, or 3DS is in progress - tell the host
      // explicitly so a custom submit button hides (and defaults to disabled when it reappears).
      configuration.onCardValidityChanged?.(false, false);
      return;
    }

    registerSubmitHandler(handleSubmitClick);
    // Signal "active but not yet valid" on activation so a host's custom submit button can appear
    // (disabled) right away. onChange then updates the valid state as the shopper fills the CVC.
    reportedValidityRef.current = false;
    configuration.onCardValidityChanged?.(false, true);
    return () => {
      unregisterSubmitHandler(handleSubmitClick);
      configuration.onCardValidityChanged?.(false, false);
    };
    // Keyed on activation only. configuration / handleSubmitClick are fresh every render; re-running on
    // them would bounce the host's external submit button through (false, false) -> (false, true) on
    // every config change, disabling it while the card is valid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, isThisCardInitialized, threeDSecureActive, registerSubmitHandler, unregisterSubmitHandler]);

  const {
    handleOnSubmit,
    handleOnSubmitAdditionalData,
    handlePaymentCompleted,
    handlePaymentFailed,
    handleActionHandled,
  } = createAdyenPaymentHandlers({
    configuration,
    handleSuccess,
    handleError,
    setThreeDSecureActive,
    setPaymentInProgress,
    setPaymentProcessing,
    enrichSubmitData: (data) => ({
      ...data,
      paymentMethod: {
        ...data.paymentMethod,
        storedPaymentMethodId: storedPaymentMethod.id,
      },
    }),
    paymentMethod: "storedcard",
  });

  const handleOnError = createAdyenErrorHandler(handleError, "storedcard", configuration.logger);

  // Tear down the Adyen element when this method unmounts (another method's result screen, destroy()).
  // Without it the secure-field iframe and its core stay alive after the widget is gone. Bumping the generation makes
  // an init still awaiting AdyenCheckout discard itself instead of mounting into a removed node.
  useEffect(
    () => () => {
      initGenerationRef.current += 1;
      customCardRef.current?.remove();
      customCardRef.current = undefined;
    },
    []
  );

  const { markBuilt } = useAdyenLocaleReinit({
    configuration,
    resolvedTheme,
    // Keyed on THIS card's id (activeStoredPaymentMethodId is null in sole mode, which used to
    // disable re-init entirely there).
    ready: Boolean(isStoredCardInitialized[storedPaymentMethod.id]),
    busy: paymentInProgress || threeDSecureActive,
    reinitialize: () => {
      initializeAdyenComponent();
      setFormErrors({ encryptedSecurityCode: { visible: false, message: undefined } });
    },
  });

  async function initializeAdyenComponent(): Promise<void> {
    const generation = ++initGenerationRef.current;
    markBuilt();

    try {
      await buildAdyenComponent(generation);
    } catch (error) {
      if (generation !== initGenerationRef.current) return;
      console.error("[StraumurCheckout] stored card initialization failed:", error);
      configuration.logger.log("error.init", { paymentMethod: "storedcard" });
      handleError({ key: "error.failedToInitializePaymentMethods" });
    }
  }

  async function buildAdyenComponent(generation: number): Promise<void> {
    const core = await AdyenCheckout({
      // This Adyen bootstrap only runs for a stored card, which means Adyen methods are present and
      // the backend returned a clientKey.
      clientKey: paymentMethods.clientKey!,
      environment: configuration.environment,
      locale: configuration.locale,
      countryCode: configuration.countryCode,
      amount: {
        value: paymentMethods.minorUnitsAmount,
        currency: paymentMethods.currency,
      },
      paymentMethodsResponse: paymentMethods.paymentMethods,
      onError: handleOnError,
      onAdditionalDetails: handleOnSubmitAdditionalData,
      onPaymentCompleted: handlePaymentCompleted,
      onPaymentFailed: handlePaymentFailed,
      onActionHandled: handleActionHandled,
    });

    if (generation !== initGenerationRef.current) return;

    // Tear down the previous element on re-init, or its secure iframe stacks up on the same span.
    customCardRef.current?.remove();
    adyenCheckoutRef.current = core;

    const reportFieldErrors = createFieldErrorReporter(configuration.logger, "storedcard");

    customCardRef.current = new CustomCard(core, {
      brands: [storedPaymentMethod.brand!],
      styles: getAdyenFieldStyles(resolvedTheme),
      onSubmit: handleOnSubmit,
      // Enter inside the secure fields: route through the gated entry point instead of Adyen's
      // direct submit(), so beforeSubmit and the double-submit lock apply there too.
      onEnterKeyPressed: () => {
        configuration.logger.log("ui.enterPressed", { paymentMethod: "storedcard" });
        handleSubmitClick();
      },
      onConfigSuccess() {
        updateStoredCardInitialization(storedPaymentMethod.id, true);
      },
      onBrand: (event) => {
        setSecurityCodePolicy(event.cvcPolicy);
      },
      onValidationError: (event) => {
        const defaultErrors: StoredCardFormError = {
          encryptedSecurityCode: { visible: false, message: undefined },
        };

        event
          .filter((x) => x.error)
          .forEach((x) => {
            defaultErrors[x.fieldType as StoredCardFormErrorField].visible = true;
            defaultErrors[x.fieldType as StoredCardFormErrorField].message = x.errorI18n;
          });

        setFormErrors(defaultErrors);
        reportFieldErrors(event);
      },
      // Validity comes from onChange, not onAllValid. Adyen fires onChange after CustomCard's own state is
      // updated, so state.isValid is exactly what submit() checks; onAllValid fires a render earlier, and
      // a click in that gap fell into submit()'s showValidation() branch and silently did nothing (#56).
      // onChange fires on every field change, so the host is only told when validity actually flips.
      onChange: (state: { isValid?: boolean }) => {
        const isValid = !!state.isValid;
        setPayButtonDisabled(!isValid);
        if (reportedValidityRef.current !== isValid) {
          reportedValidityRef.current = isValid;
          configuration.onCardValidityChanged?.(isValid, true);
          configuration.logger.log("validation.cardValidityChanged", { paymentMethod: "storedcard", isValid });
        }
      },
      placeholders: configuration.placeholders,
      // Adyen appears to ignore challengeWindowSize on CustomCard; kept for parity with the wallet configs.
      challengeWindowSize: "05",
    });

    if (storedCardElementRef.current) {
      customCardRef.current.mount(storedCardElementRef.current);
    }
  }

  useEffect(() => {
    if (isActive && !isStoredCardInitialized[storedPaymentMethod.id]) {
      initializeAdyenComponent();
    }
    // Init is triggered by a config identity change or activation; the initialized flag is a guard, not
    // a trigger, and initializeAdyenComponent is a fresh closure every render (listing it would rebuild
    // Adyen on every render). Re-init of a live element goes through useAdyenLocaleReinit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuration, isActive]);

  useEffect(() => {
    setAskConfirmRemoveStoredCard(false);
    setRemoveStoredCardError(null);
  }, [activePaymentMethod, activeStoredPaymentMethodId]);

  // When the 3DS challenge replaces the stored-card field, move focus into the container.
  useFocusOnActivate(storedCardElementRef, threeDSecureActive && isActive);

  // Keep this guard below every hook call: returning early above a hook violates the
  // rules of hooks and corrupts hook ordering across renders.
  // Deliberately NOT isObscuredByThreeDS("storedcard"): several stored-card components can be
  // mounted at once, so the one running the 3DS challenge is matched by card id via isActive.
  if (threeDSecureActive && !isActive) {
    return null;
  }

  function handleBoxChange() {
    setActivePaymentMethod("storedcard");
    setActiveStoredPaymentMethodId(storedPaymentMethod.id);
  }

  function handleAskToConfirmRemoveCard() {
    setRemoveStoredCardError(null);
    setAskConfirmRemoveStoredCard(true);
  }

  function handleCancelRemoveStoredCard() {
    setRemoveStoredCardError(null);
    setAskConfirmRemoveStoredCard(false);
  }

  async function handleConfirmRemoveStoredCard() {
    const { disableToken } = configuration.paymentFlow;

    // Guard double clicks: a second disable call for the same token would just fail.
    if (!disableToken || isRemovingStoredCard) return;

    setIsRemovingStoredCard(true);
    setRemoveStoredCardError(null);
    try {
      await disableToken(storedPaymentMethod.id);
      configuration.logger.log("ui.storedCardRemoved", { success: true });
      onStoredCardRemoved(storedPaymentMethod.id);
    } catch (error) {
      configuration.logger.log("ui.storedCardRemoved", { success: false });
      setRemoveStoredCardError(toResultMessage(error, "error.failedToSubmitRemoveStoredPaymentCard"));
    } finally {
      setIsRemovingStoredCard(false);
    }
  }

  // Amex prints a 4-digit code on the front; every other scheme a 3-digit one on the back.
  const storedSecurityCodeHint =
    storedPaymentMethod.brand === "amex"
      ? i18n.t("stored-cards.securityCode4DigitsInfo")
      : i18n.t("stored-cards.securityCode3DigitsInfo");

  const canRemoveStoredCard = configuration.paymentFlow.disableToken !== undefined;

  const headerRight =
    canRemoveStoredCard && isActive && isStoredCardInitialized[storedPaymentMethod.id] ? (
      <div className="straumur__stored-card-component__remove-stored-card-button">
        <button
          onClick={handleAskToConfirmRemoveCard}
          className="straumur__stored-card-component__remove-stored-card-button--text"
          disabled={askConfirmRemoveStoredCard || paymentInProgress}
        >
          {i18n.t("stored-cards.removeStoredCard")}
        </button>
      </div>
    ) : null;

  const confirmSection = (
    <div
      className={`${"straumur__stored-card-component__confirm-remove-stored-card"} ${
        askConfirmRemoveStoredCard ? "straumur__stored-card-component__confirm-remove-stored-card--expanded" : ""
      }`}
    >
      <div className="straumur__stored-card-component__confirm-remove-stored-card--header">
        <WarningIcon />
        <span className="straumur__stored-card-component__confirm-remove-stored-card--header--title">
          {i18n.t("stored-cards.removeStoredCardQuestion")}
        </span>
      </div>
      {removeStoredCardError && (
        <p className="straumur__stored-card-component__confirm-remove-stored-card--error" role="alert">
          {"key" in removeStoredCardError ? i18n.t(removeStoredCardError.key) : removeStoredCardError.text}
        </p>
      )}
      <div className="straumur__stored-card-component__confirm-remove-stored-card--actions">
        <button
          className="straumur__stored-card-component__confirm-remove-stored-card--actions--button"
          onClick={handleConfirmRemoveStoredCard}
          disabled={isRemovingStoredCard}
        >
          {i18n.t("stored-cards.removeStoredCardQuestionYesRemove")}
        </button>
        <button
          className="straumur__stored-card-component__confirm-remove-stored-card--actions--button"
          onClick={handleCancelRemoveStoredCard}
          disabled={isRemovingStoredCard}
        >
          {i18n.t("stored-cards.removeStoredCardQuestionCancel")}
        </button>
      </div>
    </div>
  );

  return (
    <PaymentMethodItem
      icon={
        <RenderBrandIcons
          brands={[
            {
              brand: storedPaymentMethod.brand!,
              brandFullName: storedPaymentMethod.name,
            },
          ]}
          theme={resolvedTheme}
        />
      }
      // SD-4102: a card stored with its cardholder name shows it beside the last four digits.
      title={
        storedPaymentMethod.holderName
          ? `•••• ${storedPaymentMethod.lastFour} · ${storedPaymentMethod.holderName}`
          : `•••• ${storedPaymentMethod.lastFour}`
      }
      isActive={isActive}
      isSole={isSolePaymentMethod}
      logger={configuration.logger}
      paymentMethod={"storedcard"}
      onChange={handleBoxChange}
      headerRight={headerRight}
      confirmSection={confirmSection}
    >
      <div className="straumur__processing-host">
        <div
          ref={storedCardElementRef}
          tabIndex={-1}
          style={{
            height: threeDSecureActive ? "600px" : "auto",
            // No minWidth: the widget allows 320px, and a 350px floor overflowed it. Challenge window "05"
            // is 100% wide, so it fits whatever width the host gives the widget.
          }}
        >
          {!isStoredCardInitialized[storedPaymentMethod.id] && (
            <div className="straumur__stored-card-component__loading-text">
              <LoadingIndicator label={i18n.t("payment.loading")} />
            </div>
          )}

          <div
            className="straumur__stored-card-component__form"
            style={{
              opacity: isStoredCardInitialized[storedPaymentMethod.id] && !threeDSecureActive ? 1 : 0,
              position:
                isStoredCardInitialized[storedPaymentMethod.id] && !threeDSecureActive ? "relative" : "absolute",
              transition: "opacity 0.3s ease-in-out",
            }}
          >
            <div className="straumur__stored-card-component__form--field-wrapper">
              <div className="straumur__stored-card-component__form--wrapper">
                <label className="straumur__stored-card-component__form--wrapper--label straumur__stored-card-component__form--wrapper--label--readonly">
                  {i18n.t("stored-cards.expiryDate")}
                </label>
                <span className="straumur__stored-card-component__form--wrapper--input straumur__stored-card-component__form--wrapper--input--readonly">
                  {storedPaymentMethod.expiryMonth}/{storedPaymentMethod.expiryYear}
                </span>
              </div>

              <div className="straumur__stored-card-component__form--wrapper">
                {(securityCodePolicy === "optional" || securityCodePolicy === "required") && (
                  <Fragment>
                    <label
                      className={`${"straumur__stored-card-component__form--wrapper--label"} ${
                        formErrors.encryptedSecurityCode.visible
                          ? "straumur__stored-card-component__form--wrapper--label--error"
                          : ""
                      }`}
                    >
                      {securityCodePolicy === "optional"
                        ? i18n.t("stored-cards.securityCode3DigitsOptional")
                        : i18n.t("stored-cards.securityCode3Digits")}
                    </label>
                    <span
                      className={`${"straumur__stored-card-component__form--wrapper--input"} ${
                        formErrors.encryptedSecurityCode.visible
                          ? "straumur__stored-card-component__form--wrapper--input--error"
                          : ""
                      }`}
                      data-cse="encryptedSecurityCode"
                      role="group"
                      aria-label={
                        securityCodePolicy === "optional"
                          ? i18n.t("stored-cards.securityCode3DigitsOptional")
                          : i18n.t("stored-cards.securityCode3Digits")
                      }
                    >
                      <div className="straumur__stored-card-component__form--wrapper--label--info">
                        <Tooltip content={storedSecurityCodeHint} placement="top" label={storedSecurityCodeHint}>
                          <InfoIcon />
                        </Tooltip>
                      </div>
                    </span>
                  </Fragment>
                )}
                {formErrors.encryptedSecurityCode.visible && (
                  <span className="straumur__stored-card-component__form--wrapper--error">
                    {formErrors.encryptedSecurityCode.message}
                  </span>
                )}
              </div>
            </div>

            {!configuration.hideSubmitButton && (
              <button
                className="straumur__stored-card-component__submit-button"
                disabled={payButtonDisabled || paymentInProgress}
                onClick={() => {
                  configuration.logger.log("ui.payClicked", { paymentMethod: "storedcard" });
                  void handleSubmitClick();
                }}
              >
                {paymentMethods.minorUnitsAmount === 0
                  ? i18n.t("stored-cards.saveCardDetails")
                  : paymentMethods.formattedAmount}
              </button>
            )}
          </div>
        </div>
        <ProcessingOverlay visible={paymentProcessing && isActive} />
      </div>
    </PaymentMethodItem>
  );
}

export default StoredCardComponent;
