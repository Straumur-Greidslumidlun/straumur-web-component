import { Fragment, h } from "preact";
import { LoadingIndicator } from "../shared/loading-indicator";
import { useRef, useState, useEffect, useId, StateUpdater, Dispatch } from "preact/hooks";
import { usePaymentMethodGroup } from "../payment-method-group/payment-method-group-context";
import { AdyenCheckout, CustomCard, ICore } from "@adyen/adyen-web";
import { useI18n } from "../../localizations/i18n-context";
import { Tooltip } from "../tooltip/tooltip";
import InfoIcon from "../../assets/icons/info";
import { BrandHidden } from "../../utils/renderBrandIcons";
import CheckmarkIcon from "../../assets/icons/checkmark";
import { RenderDualBrandComponent, DualBrandConfiguration } from "../render-dual-brand/render-dual-brand";
import { StraumurCheckoutConfiguration } from "../../models/models";
import { SuccessResponse } from "../../services/models";
import { createAdyenErrorHandler, createAdyenPaymentHandlers } from "../shared/create-adyen-handlers";
import { submitCardWithGate } from "../shared/before-submit-click";
import { useAdyenLocaleReinit } from "../../utils/custom-hooks/use-adyen-locale-reinit";
import { useFocusOnActivate } from "../../utils/custom-hooks/use-focus-on-activate";
import { useResolvedTheme } from "../../utils/custom-hooks/use-resolved-theme";
import { getAdyenFieldStyles } from "../../utils/adyen-field-styles";
import { ProcessingOverlay } from "../shared/processing-overlay";
import { createFieldErrorReporter } from "../../logging/field-errors";

export interface CardFormProps {
  configuration: StraumurCheckoutConfiguration;
  paymentMethods: SuccessResponse;
  onBrandHidden: Dispatch<StateUpdater<BrandHidden[]>>;
}

type CardFormError = {
  encryptedCardNumber: {
    visible: boolean;
    message?: string;
  };
  encryptedExpiryDate: {
    visible: boolean;
    message?: string;
  };
  encryptedSecurityCode: {
    visible: boolean;
    message?: string;
  };
};

type CardFormErrorField = keyof CardFormError;

// The backend caps the cardholder name at 200 characters.
const HOLDER_NAME_MAX_LENGTH = 200;

function CardForm({ configuration, paymentMethods, onBrandHidden }: CardFormProps): h.JSX.Element | null {
  const cardElementRef = useRef<HTMLDivElement>(null);
  const adyenCheckoutRef = useRef<ICore>();
  // Bumped on every init; an init that finds a newer one started meanwhile discards itself, so two
  // overlapping inits (e.g. two quick updateConfig calls) can never mount two CustomCards.
  const initGenerationRef = useRef(0);
  const customCardRef = useRef<CustomCard>();
  const { i18n } = useI18n();
  const [payButtonDisabled, setPayButtonDisabled] = useState<boolean>(true);
  // Last validity reported to the host's onCardValidityChanged (deduplicates Adyen's onChange).
  const reportedValidityRef = useRef(false);
  const [securityCodePolicy, setSecurityCodePolicy] = useState<"hidden" | "optional" | "required">("required");
  const [storePaymentMethod, setStorePaymentMethod] = useState(false);
  const [isDualBrand, setIsDualBrand] = useState(false);
  const [dualBrandConfiguration, setDualBrandConfiguration] = useState<DualBrandConfiguration | null>(null);
  const [selectedBrand, setSelectedBrand] = useState<string | null>(null);
  // Brand Adyen detected from the number (independent of the dual-brand selection); drives the CVC hint.
  const [detectedBrand, setDetectedBrand] = useState<string | null>(null);
  const storePaymentMethodRef = useRef(false);
  // SD-4102: the cardholder name is a plain field of ours, not an Adyen secure field (it is not card data).
  const holderNameRequirement = paymentMethods.shopperFields?.holderName?.requirement ?? "hidden";
  const isHolderNameShown = holderNameRequirement !== "hidden";
  const isHolderNameRequired = holderNameRequirement === "required";
  const holderNameInputId = useId();
  const [holderName, setHolderName] = useState(paymentMethods.shopperFields?.holderName?.value ?? "");
  const holderNameRef = useRef(holderName);
  const [holderNameError, setHolderNameError] = useState(false);
  // Validity of Adyen's secure fields alone, as its onChange last reported it.
  const adyenValidRef = useRef(false);
  const [formErrors, setFormErrors] = useState<CardFormError>({
    encryptedCardNumber: { visible: false },
    encryptedExpiryDate: { visible: false },
    encryptedSecurityCode: { visible: false },
  });

  const {
    activePaymentMethod,
    isPaymentMethodInitialized,
    updatePaymentMethodInitialization,
    handleSuccess,
    handleError,
    setThreeDSecureActive,
    threeDSecureActive,
    paymentInProgress,
    setPaymentInProgress,
    tryStartPayment,
    paymentProcessing,
    setPaymentProcessing,
    isObscuredByThreeDS,
    hasCard,
    registerSubmitHandler,
    unregisterSubmitHandler,
  } = usePaymentMethodGroup();

  // Adyen's card iframes can't read our CSS, so the field colors are passed in per theme.
  const resolvedTheme = useResolvedTheme(configuration.theme);

  const isHolderNameComplete = (value: string) => !isHolderNameRequired || value.trim() !== "";

  // The card is ready to pay once Adyen's fields are valid and a required name is filled in. The host's
  // onCardValidityChanged hears only when that flips.
  function reportCardValidity(): void {
    const isValid = adyenValidRef.current && isHolderNameComplete(holderNameRef.current);
    setPayButtonDisabled(!isValid);
    if (reportedValidityRef.current !== isValid) {
      reportedValidityRef.current = isValid;
      configuration.onCardValidityChanged?.(isValid, true);
      configuration.logger.log("validation.cardValidityChanged", { paymentMethod: "card", isValid });
    }
  }

  function handleHolderNameInput(event: h.JSX.TargetedEvent<HTMLInputElement, Event>) {
    const value = event.currentTarget.value;
    setHolderName(value);
    holderNameRef.current = value;
    if (isHolderNameComplete(value)) {
      setHolderNameError(false);
    }
    reportCardValidity();
  }

  async function handleSubmitClick(): Promise<void> {
    // Every entry point (pay button, Enter, the host's submitCard) passes here, so a required name is checked
    // before Adyen is asked to submit. The backend enforces it as well.
    if (!isHolderNameComplete(holderNameRef.current)) {
      setHolderNameError(true);
      return;
    }

    await submitCardWithGate(
      configuration.paymentFlow,
      () => customCardRef.current,
      {
        tryStart: tryStartPayment,
        release: () => setPaymentInProgress(false),
      },
      { logger: configuration.logger, paymentMethod: "card" }
    );
  }

  useEffect(() => {
    // Treat the card as inactive while a 3DS challenge is showing: it takes over the card container,
    // so a host's external submit button must not stay visible/clickable during the challenge.
    const isActive = activePaymentMethod === "card" && isPaymentMethodInitialized.card && !threeDSecureActive;
    if (!isActive) {
      // Nothing selected yet, a different method is active, or 3DS is in progress - tell the host
      // explicitly so a custom submit button hides (and defaults to disabled when it reappears).
      configuration.onCardValidityChanged?.(false, false);
      return;
    }

    registerSubmitHandler(handleSubmitClick);
    // Signal "active but not yet valid" on activation so a host's custom submit button can appear
    // (disabled) right away. onChange then updates the valid state as the shopper fills fields.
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
  }, [
    activePaymentMethod,
    isPaymentMethodInitialized.card,
    threeDSecureActive,
    registerSubmitHandler,
    unregisterSubmitHandler,
  ]);

  // Computed defensively (optional chaining + fallback) because it runs on every render,
  // ahead of the render guards below. Keeping every hook unconditional satisfies the Rules
  // of Hooks; initializeAdyenComponent is only ever invoked while the card method is active.
  const schemeBrands = paymentMethods.paymentMethods?.paymentMethods?.find((x) => x.type === "scheme")?.brands ?? [];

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
    enrichSubmitData: (data) => {
      const enriched = { ...data, storePaymentMethod: storePaymentMethodRef.current };
      const name = holderNameRef.current.trim();

      // Only a name the shopper could see and edit; one the merchant sent for a hidden field is added server-side.
      if (!isHolderNameShown || name === "") {
        return enriched;
      }

      return { ...enriched, paymentMethod: { ...enriched.paymentMethod, holderName: name } };
    },
    paymentMethod: "card",
  });

  const handleOnError = createAdyenErrorHandler(handleError, "card", configuration.logger);

  // Tear down the Adyen element when this method unmounts (another method's result screen, destroy()).
  // Without it the secure-field iframes and its core stay alive after the widget is gone. Bumping the generation makes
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
    ready: isPaymentMethodInitialized.card,
    busy: paymentInProgress || threeDSecureActive,
    reinitialize: () => {
      initializeAdyenComponent();
      setFormErrors({
        encryptedCardNumber: { visible: false, message: undefined },
        encryptedExpiryDate: { visible: false, message: undefined },
        encryptedSecurityCode: { visible: false, message: undefined },
      });
    },
  });

  async function initializeAdyenComponent(): Promise<void> {
    const generation = ++initGenerationRef.current;
    markBuilt();

    try {
      await buildAdyenComponent(generation);
    } catch (error) {
      if (generation !== initGenerationRef.current) return;
      // Bad clientKey, blocked Adyen script, …: never leave the shopper on an endless loader.
      console.error("[StraumurCheckout] card initialization failed:", error);
      configuration.logger.log("error.init", { paymentMethod: "card" });
      handleError({ key: "error.failedToInitializePaymentMethods" });
    }
  }

  async function buildAdyenComponent(generation: number): Promise<void> {
    const core = await AdyenCheckout({
      // This Adyen bootstrap only runs when a card method exists, which means Adyen methods are
      // present and the backend returned a clientKey.
      clientKey: paymentMethods.clientKey!,
      environment: configuration.environment,
      locale: configuration.locale,
      countryCode: configuration.countryCode,
      paymentMethodsResponse: paymentMethods.paymentMethods,
      amount: {
        value: paymentMethods.minorUnitsAmount,
        currency: paymentMethods.currency,
      },
      onSubmit: handleOnSubmit,
      onAdditionalDetails: handleOnSubmitAdditionalData,
      onError: handleOnError,
      onPaymentCompleted: handlePaymentCompleted,
      onPaymentFailed: handlePaymentFailed,
      onActionHandled: handleActionHandled,
    });

    // Superseded by a newer init while AdyenCheckout was loading: that one owns the element.
    if (generation !== initGenerationRef.current) return;

    // Fully tear down any previous instance before re-initializing (e.g. on locale change),
    // otherwise the old secure iframes leak and stack up on the same DOM node. Uses remove()
    // (destroy-style cleanup) to match the wallet components (google-pay/apple-pay buttons).
    customCardRef.current?.remove();
    adyenCheckoutRef.current = core;
    const reportFieldErrors = createFieldErrorReporter(configuration.logger, "card");

    customCardRef.current = new CustomCard(core, {
      brands: schemeBrands,
      placeholders: configuration.placeholders,
      styles: getAdyenFieldStyles(resolvedTheme),
      challengeWindowSize: "05",
      onBinLookup: (event) => {
        if (event.supportedBrandsRaw && event.supportedBrandsRaw.length > 1) {
          setIsDualBrand(true);

          setDualBrandConfiguration({
            brand1: event.supportedBrandsRaw[0].brand,
            brand1Name: event.supportedBrandsRaw[0].localeBrand,
            brand1ImageUrl: event.supportedBrandsRaw[0].brandImageUrl,
            brand2: event.supportedBrandsRaw[1].brand,
            brand2Name: event.supportedBrandsRaw[1].localeBrand,
            brand2ImageUrl: event.supportedBrandsRaw[1].brandImageUrl,
          });
        }
      },
      onBrand: (event) => {
        setSecurityCodePolicy(event.cvcPolicy);
        setDetectedBrand(event.brand === "card" ? null : event.brand);
        if (event.brand === "card") {
          onBrandHidden([]);
          setSelectedBrand(null);
          return;
        }

        const selectedBrands = schemeBrands
          .filter((x) => x !== event.brand)
          .map((x) => {
            return {
              brand: x,
            };
          });

        onBrandHidden(selectedBrands);

        if (
          schemeBrands
            .filter((x) => x === event.brand)
            .map((x) => {
              return {
                brand: x,
              };
            }).length === 1
        ) {
          setSelectedBrand(event.brand);
        }
      },
      // Enter inside the secure fields: route through the gated entry point instead of Adyen's
      // direct submit(), so beforeSubmit and the double-submit lock apply there too.
      onEnterKeyPressed: () => {
        configuration.logger.log("ui.enterPressed", { paymentMethod: "card" });
        handleSubmitClick();
      },
      onConfigSuccess() {
        updatePaymentMethodInitialization("card", true);
      },
      onValidationError: (event) => {
        const defaultErrors: CardFormError = {
          encryptedCardNumber: { visible: false, message: undefined },
          encryptedExpiryDate: { visible: false, message: undefined },
          encryptedSecurityCode: { visible: false, message: undefined },
        };

        event
          .filter((x) => x.error)
          .forEach((x) => {
            defaultErrors[x.fieldType as CardFormErrorField].visible = true;
            defaultErrors[x.fieldType as CardFormErrorField].message = x.errorI18n;
          });

        setFormErrors(defaultErrors);
        reportFieldErrors(event);
      },
      // Validity comes from onChange, not onAllValid. Adyen fires onChange after CustomCard's own state is
      // updated, so state.isValid is exactly what submit() checks; onAllValid fires a render earlier, and
      // a click in that gap fell into submit()'s showValidation() branch and silently did nothing (#56).
      // onChange fires on every field change, so the host is only told when validity actually flips.
      onChange: (state: { isValid?: boolean }) => {
        adyenValidRef.current = !!state.isValid;
        reportCardValidity();
      },
    });

    if (cardElementRef.current) {
      customCardRef.current.mount(cardElementRef.current);
    }
  }

  useEffect(() => {
    if (hasCard && activePaymentMethod === "card" && !isPaymentMethodInitialized.card) {
      initializeAdyenComponent();
    }
    // Init is triggered by a config identity change or activation; the initialized flag is a guard, not
    // a trigger, and initializeAdyenComponent is a fresh closure every render (listing it would rebuild
    // Adyen on every render). Re-init of a live element goes through useAdyenLocaleReinit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuration, activePaymentMethod]);

  useEffect(() => {
    storePaymentMethodRef.current = storePaymentMethod;
  }, [storePaymentMethod]);

  function dualBrandListener(e: h.JSX.TargetedMouseEvent<HTMLSpanElement>) {
    configuration.logger.log("ui.dualBrandSelected", { brand: e.currentTarget?.getAttribute("data-value") });
    customCardRef.current!.dualBrandingChangeHandler(e);
  }

  function handleStorePaymentMethodChange(event: h.JSX.TargetedEvent<HTMLInputElement, Event>) {
    setStorePaymentMethod(event.currentTarget.checked);
    configuration.logger.log("ui.storeDetailsToggled", { checked: event.currentTarget.checked });
  }

  // When the 3DS challenge replaces the card fields, move focus into the container.
  useFocusOnActivate(cardElementRef, threeDSecureActive && activePaymentMethod === "card");

  const securityCodeLabel =
    securityCodePolicy === "optional"
      ? i18n.t("cards.securityCode3DigitsOptional")
      : i18n.t("cards.securityCode3Digits");
  // Amex prints a 4-digit code on the front; every other scheme a 3-digit one on the back.
  const securityCodeHint =
    detectedBrand === "amex" ? i18n.t("cards.securityCode4DigitsInfo") : i18n.t("cards.securityCode3DigitsInfo");

  // Render guards live below all hooks so hook order is identical on every render.
  if (!hasCard || isObscuredByThreeDS("card")) {
    return null;
  }

  if (paymentMethods.paymentMethods?.paymentMethods?.length === 0) {
    return null;
  }

  return (
    <div className="straumur__processing-host">
      <div
        className="straumur__card-component__expandable"
        ref={cardElementRef}
        tabIndex={-1}
        style={{
          height: threeDSecureActive ? "600px" : "auto",
          // No minWidth: the widget allows 320px, and a 350px floor overflowed it. Challenge window "05"
          // is 100% wide, so it fits whatever width the host gives the widget.
        }}
      >
        {!isPaymentMethodInitialized.card && (
          <div className="straumur__card-component__loading-text">
            <LoadingIndicator label={i18n.t("payment.loading")} />
          </div>
        )}

        <div
          className="straumur__card-component__form"
          style={{
            opacity: isPaymentMethodInitialized.card && !threeDSecureActive ? 1 : 0,
            position: isPaymentMethodInitialized.card && !threeDSecureActive ? "relative" : "absolute",
            transition: "opacity 0.3s ease-in-out",
          }}
        >
          <div className="straumur__card-component__form--wrapper">
            <label
              className={`${"straumur__card-component__form--wrapper--label"} ${
                formErrors.encryptedCardNumber.visible ? "straumur__card-component__form--wrapper--label--error" : ""
              }`}
            >
              {i18n.t("cards.cardNumber")}
            </label>
            <span
              className={`${"straumur__card-component__form--wrapper--input"} ${
                formErrors.encryptedCardNumber.visible ? "straumur__card-component__form--wrapper--input--error" : ""
              }`}
              data-cse="encryptedCardNumber"
              role="group"
              aria-label={i18n.t("cards.cardNumber")}
            />
            {formErrors.encryptedCardNumber.visible && (
              <span className="straumur__card-component__form--wrapper--error">
                {formErrors.encryptedCardNumber.message}
              </span>
            )}
          </div>
          {isHolderNameShown && (
            <div className="straumur__card-component__form--wrapper">
              <label
                htmlFor={holderNameInputId}
                className={`${"straumur__card-component__form--wrapper--label"} ${
                  holderNameError ? "straumur__card-component__form--wrapper--label--error" : ""
                }`}
              >
                {isHolderNameRequired ? i18n.t("cards.holderName") : i18n.t("cards.holderNameOptional")}
              </label>
              <input
                id={holderNameInputId}
                type="text"
                className={`${"straumur__card-component__form--wrapper--input"} ${"straumur__card-component__form--wrapper--input--text"} ${
                  holderNameError ? "straumur__card-component__form--wrapper--input--error" : ""
                }`}
                autoComplete="cc-name"
                spellcheck={false}
                maxLength={HOLDER_NAME_MAX_LENGTH}
                value={holderName}
                required={isHolderNameRequired}
                aria-invalid={holderNameError}
                onInput={handleHolderNameInput}
                onBlur={() => setHolderNameError(!isHolderNameComplete(holderNameRef.current))}
              />
              {holderNameError && (
                <span className="straumur__card-component__form--wrapper--error" role="alert">
                  {i18n.t("cards.holderNameRequired")}
                </span>
              )}
            </div>
          )}
          <div className="straumur__card-component__form--field-wrapper">
            <div className="straumur__card-component__form--wrapper">
              <label
                className={`${"straumur__card-component__form--wrapper--label"} ${
                  formErrors.encryptedExpiryDate.visible ? "straumur__card-component__form--wrapper--label--error" : ""
                }`}
              >
                {i18n.t("cards.expiryDate")}
              </label>
              <span
                className={`${"straumur__card-component__form--wrapper--input"} ${
                  formErrors.encryptedExpiryDate.visible ? "straumur__card-component__form--wrapper--input--error" : ""
                }`}
                data-cse="encryptedExpiryDate"
                role="group"
                aria-label={i18n.t("cards.expiryDate")}
              />
              {formErrors.encryptedExpiryDate.visible && (
                <span className="straumur__card-component__form--wrapper--error">
                  {formErrors.encryptedExpiryDate.message}
                </span>
              )}
            </div>

            <div className="straumur__card-component__form--wrapper">
              {(securityCodePolicy === "optional" || securityCodePolicy === "required") && (
                <Fragment>
                  <label
                    className={`${"straumur__card-component__form--wrapper--label"} ${
                      formErrors.encryptedSecurityCode.visible
                        ? "straumur__card-component__form--wrapper--label--error"
                        : ""
                    }`}
                  >
                    {securityCodeLabel}
                  </label>
                  <span
                    className={`${"straumur__card-component__form--wrapper--input"} ${
                      formErrors.encryptedSecurityCode.visible
                        ? "straumur__card-component__form--wrapper--input--error"
                        : ""
                    }`}
                    data-cse="encryptedSecurityCode"
                    role="group"
                    aria-label={securityCodeLabel}
                  />
                  {formErrors.encryptedSecurityCode.visible && (
                    <span className="straumur__card-component__form--wrapper--error">
                      {formErrors.encryptedSecurityCode.message}
                    </span>
                  )}
                  <div className="straumur__card-component__form--wrapper--label--info">
                    <Tooltip content={<span>{securityCodeHint}</span>} placement="top" label={securityCodeHint}>
                      <InfoIcon />
                    </Tooltip>
                  </div>
                </Fragment>
              )}
            </div>
          </div>

          {isDualBrand && dualBrandConfiguration && (
            <RenderDualBrandComponent
              dualBrandConfiguration={dualBrandConfiguration}
              selectedBrand={selectedBrand}
              onBrandClick={dualBrandListener}
              label={i18n.t("cards.cardBrand")}
            />
          )}

          {paymentMethods.enableStoreDetails === "AskForConsent" && (
            <label className="straumur__card-component__form--wrapper--label-checkbox">
              <div
                className={`${"straumur__card-component__form--wrapper--label-checkbox--checkmark"} ${
                  storePaymentMethod
                    ? "straumur__card-component__form--wrapper--label-checkbox--checkmark--checked"
                    : ""
                }`}
              >
                <div
                  className={`${"straumur__card-component__form--wrapper--label-checkbox--checkmark--icon"} ${
                    storePaymentMethod
                      ? "straumur__card-component__form--wrapper--label-checkbox--checkmark--icon--checked"
                      : ""
                  }`}
                >
                  {/* Sits on the primary-colored checked fill, so use the on-primary (contrast) color. */}
                  <CheckmarkIcon color="var(--straumur__color-on-primary)" />
                </div>
              </div>
              <input
                type="checkbox"
                className="straumur__card-component__form--wrapper--label-checkbox--checkbox"
                checked={storePaymentMethod}
                onChange={handleStorePaymentMethodChange}
              />
              {i18n.t("cards.storePaymentMethod")}
            </label>
          )}

          {!configuration.hideSubmitButton && (
            <button
              className="straumur__card-component__submit-button"
              disabled={payButtonDisabled || paymentInProgress}
              onClick={() => {
                configuration.logger.log("ui.payClicked", { paymentMethod: "card" });
                void handleSubmitClick();
              }}
            >
              {paymentMethods.minorUnitsAmount === 0 ? i18n.t("cards.saveCardDetails") : paymentMethods.formattedAmount}
            </button>
          )}
        </div>
      </div>
      <ProcessingOverlay visible={paymentProcessing && activePaymentMethod === "card"} />
    </div>
  );
}

export default CardForm;
