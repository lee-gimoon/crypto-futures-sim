package com.cryptofuturessim.math;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.math.MathTypes.AccountMetricsInput;
import com.cryptofuturessim.math.MathTypes.ComputedAccountResult;
import com.cryptofuturessim.math.MathTypes.ComputedPositionMetrics;
import com.cryptofuturessim.math.MathTypes.FundingAllocationInput;
import com.cryptofuturessim.math.MathTypes.FundingAllocationResult;
import com.cryptofuturessim.math.MathTypes.LeverageAdjustmentInput;
import com.cryptofuturessim.math.MathTypes.LeverageAdjustmentPlan;
import com.cryptofuturessim.math.MathTypes.LeveragePositionInput;
import com.cryptofuturessim.math.MathTypes.MaxAddableIsolatedMarginInput;
import com.cryptofuturessim.math.MathTypes.MaxRemovableIsolatedMarginInput;
import com.cryptofuturessim.math.MathTypes.OpenLimitOrderInput;
import com.cryptofuturessim.math.MathTypes.OpenOrderMarginInput;
import com.cryptofuturessim.math.MathTypes.PositionMathInput;
import com.cryptofuturessim.math.MathTypes.TpSlTrigger;
import com.cryptofuturessim.math.MathTypes.TpSlValidationResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

class FuturesMathTest {

    private static final long POSITIVE_ZERO_BITS = Double.doubleToRawLongBits(0.0);

    private static void assertPositiveZero(double value) {
        assertThat(Double.doubleToRawLongBits(value)).isEqualTo(POSITIVE_ZERO_BITS);
    }

    @Nested
    @DisplayName("Domain enum wire serialization and helpers")
    class DomainEnumTests {

        private final ObjectMapper objectMapper = new ObjectMapper();

        @Test
        void serializesAndDeserializesKlineIntervalWireValuesAndSeconds() throws Exception {
            assertThat(objectMapper.writeValueAsString(KlineInterval._1M)).isEqualTo("\"1m\"");
            assertThat(objectMapper.writeValueAsString(KlineInterval._5M)).isEqualTo("\"5m\"");
            assertThat(objectMapper.writeValueAsString(KlineInterval._15M)).isEqualTo("\"15m\"");
            assertThat(objectMapper.writeValueAsString(KlineInterval._1H)).isEqualTo("\"1h\"");
            assertThat(objectMapper.writeValueAsString(KlineInterval._4H)).isEqualTo("\"4h\"");
            assertThat(objectMapper.writeValueAsString(KlineInterval._1D)).isEqualTo("\"1d\"");

            assertThat(objectMapper.readValue("\"1m\"", KlineInterval.class)).isEqualTo(KlineInterval._1M);
            assertThat(objectMapper.readValue("\"5m\"", KlineInterval.class)).isEqualTo(KlineInterval._5M);
            assertThat(objectMapper.readValue("\"15m\"", KlineInterval.class)).isEqualTo(KlineInterval._15M);
            assertThat(objectMapper.readValue("\"1h\"", KlineInterval.class)).isEqualTo(KlineInterval._1H);
            assertThat(objectMapper.readValue("\"4h\"", KlineInterval.class)).isEqualTo(KlineInterval._4H);
            assertThat(objectMapper.readValue("\"1d\"", KlineInterval.class)).isEqualTo(KlineInterval._1D);

            assertThat(KlineInterval._1M.getSeconds()).isEqualTo(60);
            assertThat(KlineInterval._5M.getSeconds()).isEqualTo(300);
            assertThat(KlineInterval._15M.getSeconds()).isEqualTo(900);
            assertThat(KlineInterval._1H.getSeconds()).isEqualTo(3600);
            assertThat(KlineInterval._4H.getSeconds()).isEqualTo(14400);
            assertThat(KlineInterval._1D.getSeconds()).isEqualTo(86400);

            assertThatThrownBy(() -> KlineInterval.fromWireValue("2h"))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void serializesAndDeserializesLeaderboardSortByWireValues() throws Exception {
            assertThat(objectMapper.writeValueAsString(LeaderboardSortBy.ROI)).isEqualTo("\"roi\"");
            assertThat(objectMapper.writeValueAsString(LeaderboardSortBy.REALIZED_PNL))
                    .isEqualTo("\"realizedPnl\"");
            assertThat(objectMapper.writeValueAsString(LeaderboardSortBy.WIN_RATE))
                    .isEqualTo("\"winRate\"");

            assertThat(objectMapper.readValue("\"roi\"", LeaderboardSortBy.class))
                    .isEqualTo(LeaderboardSortBy.ROI);
            assertThat(objectMapper.readValue("\"realizedPnl\"", LeaderboardSortBy.class))
                    .isEqualTo(LeaderboardSortBy.REALIZED_PNL);
            assertThat(objectMapper.readValue("\"winRate\"", LeaderboardSortBy.class))
                    .isEqualTo(LeaderboardSortBy.WIN_RATE);

            assertThatThrownBy(() -> LeaderboardSortBy.fromWireValue("equity"))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void parsesSymbolCodeFromStringAndValidatesDefaults() {
            assertThat(SymbolCode.fromString("BTCUSDT")).isEqualTo(SymbolCode.BTCUSDT);
            assertThat(SymbolCode.fromString("ETHUSDT")).isEqualTo(SymbolCode.ETHUSDT);
            assertThat(SymbolCode.fromString("SOLUSDT")).isEqualTo(SymbolCode.SOLUSDT);
            assertThatThrownBy(() -> SymbolCode.fromString("DOGEUSDT"))
                    .isInstanceOf(IllegalArgumentException.class);

            assertThat(TradingConstants.INITIAL_BALANCE_USDT).isEqualTo(10_000.0);
            assertThat(TradingConstants.MAKER_FEE_RATE).isEqualTo(0.0002);
            assertThat(TradingConstants.TAKER_FEE_RATE).isEqualTo(0.0005);
            assertThat(TradingConstants.MIN_LEVERAGE).isEqualTo(1);
            assertThat(TradingConstants.MAX_LEVERAGE).isEqualTo(100);
            assertThat(TradingConstants.DEFAULT_LEVERAGE).isEqualTo(10);
            assertThat(TradingConstants.DEFAULT_MARGIN_MODE).isEqualTo(MarginMode.ISOLATED);
        }
    }

    @Nested
    @DisplayName("tickSize and stepSize rounding")
    class RoundingTests {

        @Test
        void roundsPricesAndQuantitiesToExactSymbolSpecs() {
            assertThat(FuturesMath.roundPrice(SymbolCode.BTCUSDT, 95123.46)).isEqualTo(95123.5);
            assertThat(FuturesMath.roundPrice(SymbolCode.ETHUSDT, 3412.567)).isEqualTo(3412.57);
            assertThat(FuturesMath.roundPrice(SymbolCode.SOLUSDT, 210.994)).isEqualTo(210.99);

            assertThat(FuturesMath.roundQuantity(SymbolCode.BTCUSDT, 0.1236)).isEqualTo(0.124);
            assertThat(FuturesMath.floorQuantity(SymbolCode.BTCUSDT, 0.1239)).isEqualTo(0.123);
            assertThat(FuturesMath.floorQuantity(SymbolCode.ETHUSDT, 1.239)).isEqualTo(1.23);
            assertThat(FuturesMath.floorQuantity(SymbolCode.SOLUSDT, 12.99)).isEqualTo(12.9);

            // IEEE-754 exact multiple tolerance (0.3 / 0.1 = 2.9999999999999996)
            assertThat(FuturesMath.floorToStep(0.3, 0.1)).isEqualTo(0.3);
            assertThat(FuturesMath.roundToStep(0.3, 0.1)).isEqualTo(0.3);
            assertThat(FuturesMath.floorToStep(0.0, 0.1)).isEqualTo(0.0);
            assertThat(FuturesMath.floorToStep(-1.0, 0.1)).isEqualTo(0.0);
            assertThat(FuturesMath.roundToStep(1.0, 0.0)).isEqualTo(0.0);
        }

        @Test
        void roundsPositiveAndNegativeHalfwayValuesSymmetricallyWithoutProducingNegativeZero() {
            assertThat(FuturesMath.roundToDecimals(1.5, 0)).isEqualTo(2.0);
            assertThat(FuturesMath.roundToDecimals(-1.5, 0)).isEqualTo(-2.0);
            assertThat(FuturesMath.roundToDecimals(1.005, 2)).isEqualTo(1.01);
            assertThat(FuturesMath.roundToDecimals(-1.005, 2)).isEqualTo(-1.01);
            assertThat(FuturesMath.roundUsdt(0.0000005)).isEqualTo(0.000001);
            assertThat(FuturesMath.roundUsdt(-0.0000005)).isEqualTo(-0.000001);
            assertPositiveZero(FuturesMath.roundToDecimals(-1e-12, 6));
            assertPositiveZero(FuturesMath.roundUsdt(-0.0));
            assertPositiveZero(FuturesMath.roundUsdt(Double.NaN));
            assertPositiveZero(FuturesMath.roundUsdt(Double.POSITIVE_INFINITY));

            // Exact CI fast-check counterexample (seed: -1288511181) where raw uPnL lands on .5 micro-USDT
            double entry = 2.947903250009404;
            double mark = 166279.9140719751;
            double qty = 99.99999999999996;
            double longPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, entry, mark, qty);
            double shortPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.SHORT, entry, mark, qty);
            assertThat(longPnl).isEqualTo(16627696.616873);
            assertThat(shortPnl).isEqualTo(-16627696.616873);
            assertThat(longPnl + shortPnl).isEqualTo(0.0);

            // Funding fee symmetry on exact .5 micro-USDT boundary
            double longFunding = FuturesMath.calculateFundingFee(PositionSide.LONG, 100.000005, 1.0, 0.1);
            double shortFunding = FuturesMath.calculateFundingFee(PositionSide.SHORT, 100.000005, 1.0, 0.1);
            assertThat(longFunding + shortFunding).isEqualTo(0.0);
        }
    }

    @Nested
    @DisplayName("uPnL, ROE%, and Fees across leverage tiers (1x/10x/50x/100x)")
    class PnlRoeFeeTests {

        @ParameterizedTest(name = "leverage={0}x")
        @ValueSource(ints = {1, 10, 50, 100})
        void computesLongAndShortUpnlAndRoePercentAtLeverageTier(int lev) {
            double entry = 100_000.0;
            double qty = 0.1;
            double im = FuturesMath.calculateInitialMargin(entry, qty, lev);
            assertThat(im).isCloseTo((entry * qty) / lev, within(1e-6));

            // +1% price move
            double longPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, entry, 101_000.0, qty);
            assertThat(longPnl).isEqualTo(100.0);
            assertThat(FuturesMath.calculateRoePercent(longPnl, im)).isCloseTo(lev, within(1e-2));

            // -1% price move favors SHORT
            double shortPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.SHORT, entry, 99_000.0, qty);
            assertThat(shortPnl).isEqualTo(100.0);
            assertThat(FuturesMath.calculateRoePercent(shortPnl, im)).isCloseTo(lev, within(1e-2));
        }

        @Test
        void calculatesMakerAndTakerFeesAccurately() {
            assertThat(FuturesMath.calculateFee(100_000.0, 0.5, FeeRole.MAKER))
                    .isCloseTo(100_000.0 * 0.5 * TradingConstants.MAKER_FEE_RATE, within(1e-6));
            assertThat(FuturesMath.calculateFee(100_000.0, 0.5, FeeRole.TAKER))
                    .isCloseTo(100_000.0 * 0.5 * TradingConstants.TAKER_FEE_RATE, within(1e-6));
        }

        @Test
        void locksZeroMarginForReduceOnlyLimitOrdersAndImPlusTakerFeeOtherwise() {
            assertThat(FuturesMath.calculateOrderLockedMargin(100_000.0, 0.1, 10, true)).isEqualTo(0.0);
            assertThat(FuturesMath.calculateOrderLockedMargin(100_000.0, 0.1, 10, false))
                    .isCloseTo(1005.0, within(1e-6));
        }
    }

    @Nested
    @DisplayName("Isolated liquidation price and boundary checks")
    class IsolatedLiquidationTests {

        @ParameterizedTest
        @EnumSource(SymbolCode.class)
        void ensures100xEntryLiquidationPriceNeverCrossesEntryPrice(SymbolCode symbol) {
            double entry = TradingConstants.spec(symbol).defaultReferencePrice();
            double qty = 1.0;
            double im = FuturesMath.calculateInitialMargin(entry, qty, 100);

            double longLiq = FuturesMath.calculateIsolatedLiquidationPrice(
                    symbol, PositionSide.LONG, entry, qty, im);
            assertThat(longLiq).isGreaterThan(0.0).isLessThan(entry);
            assertThat(FuturesMath.isIsolatedLiquidated(symbol, PositionSide.LONG, entry, entry, qty, im))
                    .isFalse();
            assertThat(FuturesMath.isIsolatedLiquidated(
                    symbol, PositionSide.LONG, entry, longLiq - 0.1, qty, im)).isTrue();

            double shortLiq = FuturesMath.calculateIsolatedLiquidationPrice(
                    symbol, PositionSide.SHORT, entry, qty, im);
            assertThat(shortLiq).isGreaterThan(entry);
            assertThat(FuturesMath.isIsolatedLiquidated(symbol, PositionSide.SHORT, entry, entry, qty, im))
                    .isFalse();
            assertThat(FuturesMath.isIsolatedLiquidated(
                    symbol, PositionSide.SHORT, entry, shortLiq + 0.1, qty, im)).isTrue();
        }

        @Test
        void clamps1xLongLiquidationPriceSafelyToZero() {
            double entry = 50_000.0;
            double qty = 0.2;
            double im = FuturesMath.calculateInitialMargin(entry, qty, 1); // 10,000 USDT full collateral
            double longLiq = FuturesMath.calculateIsolatedLiquidationPrice(
                    SymbolCode.BTCUSDT, PositionSide.LONG, entry, qty, im);
            assertThat(longLiq).isEqualTo(0.0);
        }
    }

    @Nested
    @DisplayName("Cross margin liquidation and account metrics")
    class CrossLiquidationAndAccountMetricsTests {

        @Test
        void triggersCrossLiquidationWhenCrossEquityDropsToOrBelowTotalCrossMm() {
            double entry = 100_000.0;
            double qty = 1.0;
            PositionMathInput crossPos = new PositionMathInput(
                    "p1",
                    SymbolCode.BTCUSDT,
                    PositionSide.LONG,
                    MarginMode.CROSS,
                    10,
                    qty,
                    entry,
                    0.0,
                    null,
                    null
            );

            ComputedAccountResult base = FuturesMath.calculateAccountMetrics(
                    AccountMetricsInput.of(
                            TradingConstants.INITIAL_BALANCE_USDT,
                            List.of(crossPos),
                            List.of(),
                            Map.of(SymbolCode.BTCUSDT, entry)
                    )
            );

            assertThat(base.isCrossLiquidated()).isFalse();
            assertThat(base.account().totalEquity()).isEqualTo(10_000.0);
            assertThat(base.account().availableBalance()).isEqualTo(0.0);
            assertThat(base.account().crossEquity()).isEqualTo(10_000.0);
            assertThat(base.account().totalCrossMM()).isEqualTo(400.0);
            assertThat(base.account().marginRatio()).isEqualTo(4.0);
            ComputedPositionMetrics metrics = base.positionMetrics().get("p1");
            assertThat(metrics).isNotNull();
            double liqPrice = metrics.liquidationPrice();
            assertThat(liqPrice).isGreaterThan(90_000.0).isLessThan(91_000.0);

            // Price drops below cross liquidation price
            ComputedAccountResult crashed = FuturesMath.calculateAccountMetrics(
                    AccountMetricsInput.of(
                            TradingConstants.INITIAL_BALANCE_USDT,
                            List.of(crossPos),
                            List.of(),
                            Map.of(SymbolCode.BTCUSDT, liqPrice - 10.0)
                    )
            );

            assertThat(crashed.isCrossLiquidated()).isTrue();
            assertThat(FuturesMath.isCrossLiquidated(
                    crashed.account().crossEquity(), crashed.account().totalCrossMM())).isTrue();
        }

        @Test
        void computesMixedIsolatedCrossAndOpenOrdersAccountSnapshot() {
            PositionMathInput isoPos = new PositionMathInput(
                    "iso-1",
                    SymbolCode.ETHUSDT,
                    PositionSide.SHORT,
                    MarginMode.ISOLATED,
                    10,
                    1.0,
                    3_000.0,
                    300.0,
                    null,
                    null
            );
            PositionMathInput crossPos = new PositionMathInput(
                    "cross-1",
                    SymbolCode.BTCUSDT,
                    PositionSide.LONG,
                    MarginMode.CROSS,
                    20,
                    0.2,
                    100_000.0,
                    0.0,
                    null,
                    null
            );

            ComputedAccountResult result = FuturesMath.calculateAccountMetrics(new AccountMetricsInput(
                    10_000.0,
                    10_000.0,
                    250.0,
                    1,
                    List.of(isoPos, crossPos),
                    List.of(new OpenOrderMarginInput(150.0)),
                    Map.of(SymbolCode.ETHUSDT, 2_900.0, SymbolCode.BTCUSDT, 101_000.0)
            ));

            // iso uPnL = +100, iso MM = 2900 * 1 * 0.005 = 14.5, isoEquity = 400
            // cross IM = 1000, cross uPnL = +200, cross MM = 101000 * 0.2 * 0.004 = 80.8
            // crossWallet = 9700, crossEquity = 9900
            // available = 10000 - 300 - 1000 - 150 + 200 = 8750
            // totalEquity = 10000 + 300 = 10300, roi = 3.0%
            // totalMM = 95.3, effectiveEquity = 9900 + 400 = 10300, marginRatio = round(95.3 / 10300 * 100, 2) = 0.93
            assertThat(result.account().walletBalance()).isEqualTo(10_000.0);
            assertThat(result.account().initialBalance()).isEqualTo(10_000.0);
            assertThat(result.account().availableBalance()).isEqualTo(8_750.0);
            assertThat(result.account().totalEquity()).isEqualTo(10_300.0);
            assertThat(result.account().unrealizedPnl()).isEqualTo(300.0);
            assertThat(result.account().realizedPnl()).isEqualTo(250.0);
            assertThat(result.account().roiPercent()).isEqualTo(3.0);
            assertThat(result.account().isolatedUsed()).isEqualTo(300.0);
            assertThat(result.account().crossInitialMargin()).isEqualTo(1_000.0);
            assertThat(result.account().orderLockedMargin()).isEqualTo(150.0);
            assertThat(result.account().crossEquity()).isEqualTo(9_900.0);
            assertThat(result.account().totalCrossMM()).isEqualTo(80.8);
            assertThat(result.account().marginRatio()).isEqualTo(0.93);
            assertThat(result.account().resetCount()).isEqualTo(1);
            assertThat(result.isCrossLiquidated()).isFalse();
            assertThat(result.positionMetrics()).containsKeys("iso-1", "cross-1");
        }

        @Test
        void calculatesCrossLiquidationPriceDirectlyWithSharedBuffer() {
            double mm = FuturesMath.calculateMaintenanceMargin(SymbolCode.ETHUSDT, 3000.0, 10.0);
            assertThat(mm).isCloseTo(150.0, within(1e-6));
            double liqLong = FuturesMath.calculateCrossLiquidationPrice(
                    SymbolCode.ETHUSDT, PositionSide.LONG, 3000.0, 10.0, 5000.0);
            assertThat(liqLong).isGreaterThan(2500.0).isLessThan(2600.0);
            double liqShort = FuturesMath.calculateCrossLiquidationPrice(
                    SymbolCode.ETHUSDT, PositionSide.SHORT, 3000.0, 10.0, 5000.0);
            assertThat(liqShort).isGreaterThan(3400.0).isLessThan(3500.0);
        }
    }

    @Nested
    @DisplayName("Merged entry price, TP/SL validation & triggers, max order quantity")
    class EntryTpSlAndMaxQtyTests {

        @Test
        void computesWeightedAverageEntryPriceWhenAddingToPosition() {
            assertThat(FuturesMath.calculateMergedEntryPrice(
                    0.1, 90_000.0, 0.3, 94_000.0, SymbolCode.BTCUSDT)).isEqualTo(93_000.0);
            // Like Binance, the average is not snapped to the 0.1 tick (8-decimal precision kept)
            assertThat(FuturesMath.calculateMergedEntryPrice(
                    0.001, 95_000.0, 0.002, 95_000.2, SymbolCode.BTCUSDT)).isEqualTo(95_000.13333333);
        }

        @Test
        void validatesAndTriggersTpSlWithExactKoreanMessages() {
            assertThat(FuturesMath.validateTpSlPrices(PositionSide.LONG, 100.0, 110.0, 90.0))
                    .isEqualTo(TpSlValidationResult.ok());

            TpSlValidationResult longBadTp =
                    FuturesMath.validateTpSlPrices(PositionSide.LONG, 100.0, 95.0, 90.0);
            assertThat(longBadTp.valid()).isFalse();
            assertThat(longBadTp.reason()).isEqualTo("롱 포지션의 익절가(TP)는 기준 가격보다 높아야 합니다.");

            TpSlValidationResult longBadSl =
                    FuturesMath.validateTpSlPrices(PositionSide.LONG, 100.0, 110.0, 105.0);
            assertThat(longBadSl.valid()).isFalse();
            assertThat(longBadSl.reason()).isEqualTo("롱 포지션의 손절가(SL)는 기준 가격보다 낮아야 합니다.");

            assertThat(FuturesMath.validateTpSlPrices(PositionSide.SHORT, 100.0, 90.0, 110.0))
                    .isEqualTo(TpSlValidationResult.ok());

            TpSlValidationResult shortBadTp =
                    FuturesMath.validateTpSlPrices(PositionSide.SHORT, 100.0, 105.0, 110.0);
            assertThat(shortBadTp.valid()).isFalse();
            assertThat(shortBadTp.reason()).isEqualTo("숏 포지션의 익절가(TP)는 기준 가격보다 낮아야 합니다.");

            TpSlValidationResult shortBadSl =
                    FuturesMath.validateTpSlPrices(PositionSide.SHORT, 100.0, 90.0, 95.0);
            assertThat(shortBadSl.valid()).isFalse();
            assertThat(shortBadSl.reason()).isEqualTo("숏 포지션의 손절가(SL)는 기준 가격보다 높아야 합니다.");

            assertThat(FuturesMath.validateTpSlPrices(PositionSide.LONG, 100.0, null, null).valid())
                    .isTrue();

            assertThat(FuturesMath.isTpSlTriggered(PositionSide.LONG, 110.0, 110.0, 90.0))
                    .isEqualTo(TpSlTrigger.TP);
            assertThat(FuturesMath.isTpSlTriggered(PositionSide.LONG, 90.0, 110.0, 90.0))
                    .isEqualTo(TpSlTrigger.SL);
            assertThat(FuturesMath.isTpSlTriggered(PositionSide.LONG, 100.0, 110.0, 90.0))
                    .isNull();

            assertThat(FuturesMath.isTpSlTriggered(PositionSide.SHORT, 90.0, 90.0, 110.0))
                    .isEqualTo(TpSlTrigger.TP);
            assertThat(FuturesMath.isTpSlTriggered(PositionSide.SHORT, 110.0, 90.0, 110.0))
                    .isEqualTo(TpSlTrigger.SL);
            assertThat(FuturesMath.isTpSlTriggered(PositionSide.SHORT, 100.0, 90.0, 110.0))
                    .isNull();
        }

        @Test
        void computesSliderMaxOrderQuantityWithinAvailableBalancePlusTakerFee() {
            double qty100 = FuturesMath.calculateMaxOrderQuantity(
                    10_000.0, 100_000.0, 10, SymbolCode.BTCUSDT, 100.0);
            double qty50 = FuturesMath.calculateMaxOrderQuantity(
                    10_000.0, 100_000.0, 10, SymbolCode.BTCUSDT, 50.0);
            assertThat(qty100).isGreaterThan(0.99).isLessThan(1.0);
            assertThat(FuturesMath.calculateOrderLockedMargin(100_000.0, qty100, 10, false))
                    .isLessThanOrEqualTo(10_000.0);
            assertThat(qty50).isLessThanOrEqualTo(qty100 / 2.0 + 0.001);
        }
    }

    @Nested
    @DisplayName("Funding fee calculation and Binance standard margin allocation")
    class FundingTests {

        @Test
        void computesDirectionalFundingFeesForPositiveNegativeAndZeroRates() {
            assertThat(FuturesMath.calculateFundingFee(PositionSide.LONG, 95_000.0, 0.1, 0.0001))
                    .isEqualTo(-0.95);
            assertThat(FuturesMath.calculateFundingFee(PositionSide.SHORT, 95_000.0, 0.1, 0.0001))
                    .isEqualTo(0.95);

            assertThat(FuturesMath.calculateFundingFee(PositionSide.LONG, 95_000.0, 0.1, -0.0002))
                    .isEqualTo(1.9);
            assertThat(FuturesMath.calculateFundingFee(PositionSide.SHORT, 95_000.0, 0.1, -0.0002))
                    .isEqualTo(-1.9);

            assertPositiveZero(FuturesMath.calculateFundingFee(PositionSide.LONG, 95_000.0, 0.1, 0.0));
            assertThat(FuturesMath.calculateFundingFee(PositionSide.LONG, 0.0, 0.1, 0.0001)).isEqualTo(0.0);
            assertThat(FuturesMath.calculateFundingFee(PositionSide.LONG, 95_000.0, 0.0, 0.0001)).isEqualTo(0.0);
            assertThat(FuturesMath.calculateFundingFee(PositionSide.LONG, Double.NaN, 0.1, 0.0001)).isEqualTo(0.0);
        }

        @Test
        void creditsPositiveFundingDirectlyToWalletBalanceWithoutChangingIsolatedMargin() {
            FundingAllocationResult res = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.ISOLATED, 12.5, 10_000.0, 9_000.0, 1_000.0, 0.0
            ));
            assertThat(res).isEqualTo(new FundingAllocationResult(12.5, 10_012.5, 0.0, 1_000.0));
        }

        @Test
        void deductsIsolatedFundingFromAvailableBalanceFirstThenShortfallFromIsolatedMargin() {
            FundingAllocationResult covered = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.ISOLATED, -15.0, 2_000.0, 1_000.0, 1_000.0, 0.0
            ));
            assertThat(covered).isEqualTo(new FundingAllocationResult(-15.0, 1_985.0, 0.0, 1_000.0));

            FundingAllocationResult partial = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.ISOLATED, -35.0, 1_510.0, 10.0, 1_000.0, 500.0
            ));
            assertThat(partial).isEqualTo(new FundingAllocationResult(-35.0, 1_475.0, -25.0, 975.0));

            FundingAllocationResult clamped = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.ISOLATED, -500.0, 600.0, 0.0, 100.0, 500.0
            ));
            assertThat(clamped).isEqualTo(new FundingAllocationResult(-100.0, 500.0, -100.0, 0.0));
        }

        @Test
        void deductsCrossFundingFromWalletBalanceWhileProtectingOtherIsolatedUsedFloor() {
            FundingAllocationResult normal = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.CROSS, -25.0, 1_000.0, 500.0, 0.0, 200.0
            ));
            assertThat(normal).isEqualTo(new FundingAllocationResult(-25.0, 975.0, 0.0, 0.0));

            FundingAllocationResult floored = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.CROSS, -500.0, 250.0, 0.0, 0.0, 200.0
            ));
            assertThat(floored).isEqualTo(new FundingAllocationResult(-50.0, 200.0, 0.0, 0.0));

            FundingAllocationResult zero = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.CROSS, 0.0, 1_000.0, 1_000.0, 0.0, 0.0
            ));
            assertThat(zero).isEqualTo(new FundingAllocationResult(0.0, 1_000.0, 0.0, 0.0));

            // Wallet already below the floor: the debit is waived, never credited
            FundingAllocationResult below = FuturesMath.allocateFundingPayment(new FundingAllocationInput(
                    MarginMode.CROSS, -10.5, 9_945.071, 344.571, 0.0, 14_858.0
            ));
            assertThat(below).isEqualTo(new FundingAllocationResult(0.0, 9_945.071, 0.0, 0.0));
        }

        @Test
        void isolatedEntryIsCappedByRealizedWalletWhileCrossUsesAvailableBalance() {
            assertThat(FuturesMath.calculateEntryMarginCapacity(MarginMode.CROSS, 15_202.5, 9_952.5, 1_000.0))
                    .isEqualTo(15_202.5);
            assertThat(FuturesMath.calculateEntryMarginCapacity(MarginMode.ISOLATED, 15_202.5, 9_952.5, 1_000.0))
                    .isEqualTo(8_952.5);
        }
    }

    @Nested
    @DisplayName("Isolated margin add/remove caps and live leverage adjustment planning")
    class MarginCapsAndLeveragePlanTests {

        @Test
        void capsMaxAddableIsolatedMarginByBothAvailableBalanceAndCrossWalletBalance() {
            assertThat(FuturesMath.calculateMaxAddableIsolatedMargin(
                    new MaxAddableIsolatedMarginInput(3_000.0, 2_000.0, 1_000.0))).isEqualTo(1_000.0);
            assertThat(FuturesMath.calculateMaxAddableIsolatedMargin(
                    new MaxAddableIsolatedMarginInput(400.0, 2_000.0, 1_000.0))).isEqualTo(400.0);
            assertThat(FuturesMath.calculateMaxAddableIsolatedMargin(
                    new MaxAddableIsolatedMarginInput(Double.NaN, 1_000.0, 0.0))).isEqualTo(0.0);
        }

        @Test
        void computesMaxRemovableIsolatedMarginProtectingRequiredImMmAndUnrealizedLoss() {
            // Profit cannot be withdrawn when isolatedMargin == requiredIM
            assertThat(FuturesMath.calculateMaxRemovableIsolatedMargin(new MaxRemovableIsolatedMarginInput(
                    SymbolCode.BTCUSDT, PositionSide.LONG, 95_000.0, 98_000.0, 0.1, 10, 950.0
            ))).isEqualTo(0.0);

            // Added +500 margin, flat -> 500 removable
            assertThat(FuturesMath.calculateMaxRemovableIsolatedMargin(new MaxRemovableIsolatedMarginInput(
                    SymbolCode.BTCUSDT, PositionSide.LONG, 95_000.0, 95_000.0, 0.1, 10, 1_450.0
            ))).isEqualTo(500.0);

            // Added +500 margin, unrealized loss -200 -> 300 removable
            assertThat(FuturesMath.calculateMaxRemovableIsolatedMargin(new MaxRemovableIsolatedMarginInput(
                    SymbolCode.BTCUSDT, PositionSide.LONG, 95_000.0, 93_000.0, 0.1, 10, 1_450.0
            ))).isEqualTo(300.0);

            // Maintenance margin > requiredIM floor protection (e.g. 1x? no, 100x after huge price rise)
            // Entry 100,000, qty 0.1, 100x -> requiredIM = 100; mark 300,000 -> MM = 120; margin 150 -> 30 removable
            assertThat(FuturesMath.calculateMaxRemovableIsolatedMargin(new MaxRemovableIsolatedMarginInput(
                    SymbolCode.BTCUSDT, PositionSide.LONG, 100_000.0, 300_000.0, 0.1, 100, 150.0
            ))).isEqualTo(30.0);

            // Invalid input -> 0
            assertThat(FuturesMath.calculateMaxRemovableIsolatedMargin(new MaxRemovableIsolatedMarginInput(
                    SymbolCode.BTCUSDT, PositionSide.LONG, 0.0, 95_000.0, 0.1, 10, 950.0
            ))).isEqualTo(0.0);
        }

        @Test
        void plansIsolatedCrossLeverageAdjustmentsAndOpenLimitOrderLockedMarginDeltas() {
            LeveragePositionInput isoPos = new LeveragePositionInput(
                    SymbolCode.BTCUSDT,
                    PositionSide.LONG,
                    MarginMode.ISOLATED,
                    10,
                    0.1,
                    95_000.0,
                    950.0
            );
            List<OpenLimitOrderInput> limitOrders = List.of(
                    new OpenLimitOrderInput(
                            90_000.0,
                            0.1,
                            false,
                            FuturesMath.calculateOrderLockedMargin(90_000.0, 0.1, 10, false)
                    ),
                    new OpenLimitOrderInput(99_000.0, 0.1, true, 0.0)
            );

            LeverageAdjustmentPlan raisePlan = FuturesMath.planLeverageAdjustment(
                    new LeverageAdjustmentInput(isoPos, limitOrders, 20));
            assertThat(raisePlan.isolatedMarginDelta()).isEqualTo(0.0);
            assertThat(raisePlan.nextIsolatedMargin()).isEqualTo(950.0);
            assertThat(raisePlan.orderLockedMarginDelta()).isCloseTo(-450.0, within(1e-4));
            assertThat(raisePlan.totalMarginDelta()).isCloseTo(-450.0, within(1e-4));
            assertThat(raisePlan.estimatedLiquidationPrice()).isGreaterThan(0.0);

            LeverageAdjustmentPlan lowerPlan = FuturesMath.planLeverageAdjustment(
                    new LeverageAdjustmentInput(isoPos, limitOrders, 5));
            assertThat(lowerPlan.isolatedMarginDelta()).isCloseTo(950.0, within(1e-4));
            assertThat(lowerPlan.nextIsolatedMargin()).isCloseTo(1_900.0, within(1e-4));
            assertThat(lowerPlan.orderLockedMarginDelta()).isCloseTo(900.0, within(1e-4));
            assertThat(lowerPlan.totalMarginDelta()).isCloseTo(1_850.0, within(1e-4));

            LeveragePositionInput crossPos = new LeveragePositionInput(
                    SymbolCode.BTCUSDT,
                    PositionSide.LONG,
                    MarginMode.CROSS,
                    10,
                    0.1,
                    95_000.0,
                    0.0
            );
            LeverageAdjustmentPlan crossPlan = FuturesMath.planLeverageAdjustment(
                    new LeverageAdjustmentInput(crossPos, List.of(), 20));
            assertThat(crossPlan.crossInitialMarginDelta()).isCloseTo(-475.0, within(1e-4));
            assertThat(crossPlan.estimatedLiquidationPrice()).isNull();

            LeverageAdjustmentPlan noPosPlan = FuturesMath.planLeverageAdjustment(
                    new LeverageAdjustmentInput(null, limitOrders, 20));
            assertThat(noPosPlan.isolatedMarginDelta()).isEqualTo(0.0);
            assertThat(noPosPlan.crossInitialMarginDelta()).isEqualTo(0.0);
            assertThat(noPosPlan.orderLockedMarginDelta()).isCloseTo(-450.0, within(1e-4));
            assertThat(noPosPlan.estimatedLiquidationPrice()).isNull();
        }
    }
}
