import { Meteor } from "meteor/meteor";
import moment from "moment-timezone";
import _ from "underscore";
import { check, Match } from "meteor/check";
import { EJSON } from "meteor/ejson";
const { performance } = require("perf_hooks");
import {
    EarningsReleases,
    RatingChanges,
    ResearchCompanies,
    RatingScales,
    Settings,
    Stocks,
    SymbolMappings,
} from "../lib/collections";
import { Permissions } from "../lib/permissions";
import { Utils } from "../lib/utils";
import { FirmScoring } from "../lib/firm-scoring";
import { ServerUtils, yahooFinance } from "./utils";

const dateStringSortDesc = { dateString: -1 };
const researchFirmIDsToExclude = ["vt29AuAATaAu7r3rS", "TMbx3pyYK8gSqH3W6"];
const YYYY_MM_DD = Utils.dateFormat;
const ADJ_CLOSE = "adjClose";
const nonCanadaFilter = {
    currencyCode: { $nin: ["CND"] },
    exchange: { $nin: ["NASDAQ Other OTC"] },
};
const companyConfirmedFilter = { reportSourceFlag: 1 };

const getRatingChangesQuery = () => {
    return {
        researchFirmId: { $nin: researchFirmIDsToExclude },
        dateString: {
            $gte: Utils.monthsAgo(Utils.ratingChangesLookbackMonths),
        },
    };
};

Meteor.methods({
    async getLatestRatingChanges() {
        console.log("getLatestRatingChanges");
        const ratingChanges = await RatingChanges.find(
            getRatingChangesQuery(),
            {
                sort: dateStringSortDesc,
                limit: await ServerUtils.ratingsChangesLimitGlobal(),
            },
        ).fetchAsync();

        return await ServerUtils.getExtraRatingChangeData(ratingChanges);
    },

    async getLatestRatingChangesForSymbol(symbol) {
        check(symbol, String);
        console.log("getLatestRatingChangesForSymbol", symbol);

        const ratingChanges = await RatingChanges.find(
            _.extend(getRatingChangesQuery(), {
                symbol: symbol,
            }),
            {
                sort: dateStringSortDesc,
                limit: await ServerUtils.ratingsChangesLimitSymbol(),
            },
        ).fetchAsync();

        return await ServerUtils.getExtraRatingChangeData(ratingChanges);
    },

    async getRatingChangeMetadata() {
        return {
            numChanges: await RatingChanges.find().countAsync(),
            numFirms: await ResearchCompanies.find().countAsync(),
        };
    },

    async ratingChangesForSymbol(options) {
        check(options, {
            symbol: String,
            startDate: String,
            endDate: String,
        });
        const { symbol, startDate, endDate } = options;
        console.log("calling ratingChangesForSymbol", options);

        let query = {
            symbol,
            $and: [{ dateString: { $gte: startDate, $lte: endDate } }],
        };
        if (!(await Permissions.isPremium())) {
            const lookback = await Utils.getCachedSetting(
                "clientSettings.upcomingEarningsReleases.numberOfDaysBeforeTodayForRatingChangesPublicationIfNoUser",
            );
            const noUserStartDate = moment()
                .subtract(lookback, "days")
                .format(YYYY_MM_DD);

            query.$and.push({
                dateString: { $gte: noUserStartDate },
            });
        }

        return await RatingChanges.find(query, {
            fields: {
                _id: 1,
                symbol: 1,
                date: 1,
                dateString: 1,
                oldRatingId: 1,
                newRatingId: 1,
                researchFirmId: 1,
            },
            sort: { dateString: 1 },
        }).fetchAsync();
    },

    async getPricesForSymbol(symbol) {
        check(symbol, String);

        await ServerUtils.runPremiumCheck(this);
        return await ServerUtils.prices.getAllPrices(symbol);
    },

    async emailPricesForSymbol(symbol) {
        const prices = await Meteor.callAsync("getPricesForSymbol", symbol);
        const maxDate = Utils.getMinMaxDate(prices).max;
        await ServerUtils.emailJSON(
            prices,
            `${symbol}_prices_${maxDate}.json`,
            `prices for ${symbol} - ${maxDate}`,
        );
    },

    async getEarliestRatingChange(symbol) {
        check(symbol, String);

        const r = await RatingChanges.findOneAsync(
            { symbol },
            { sort: { dateString: 1 }, fields: { dateString: 1 } },
        );
        return r?.dateString;
    },

    async getUpcomingEarningsReleases() {
        const daysToAdd = this.userId
            ? 10
            : await Utils.getCachedSetting(
                  "clientSettings.upcomingEarningsReleases.numberOfDaysFromTodayForEarningsReleasesPublicationIfNoUser",
              );
        const startDate = Utils.convertToNumberDate(Utils.todaysDate());
        const endDate = Utils.convertToNumberDate(
            Utils.businessAdd(Utils.todaysDate(), daysToAdd),
        );

        const query = {
            $and: [
                {
                    reportDateNextFiscalQuarter: {
                        $gte: startDate,
                        $lte: endDate,
                    },
                },
                {
                    ...nonCanadaFilter,
                },
                {
                    ...companyConfirmedFilter,
                },
            ],
        };
        console.log("getUpcomingEarningsReleases", { startDate, endDate });

        const earningsReleases = await EarningsReleases.find(query, {
            sort: {
                reportDateNextFiscalQuarter: 1,
                asOf: -1,
            },
        }).fetchAsync();

        const sorted = _.sortBy(earningsReleases, (e) => {
            // see _convertQuandlZEAfieldName for more info
            return (
                e.reportDateNextFiscalQuarter * 10 +
                (e.reportTimeOfDayCode === 2
                    ? 1
                    : e.reportTimeOfDayCode === 3
                      ? 2
                      : e.reportTimeOfDayCode === 1
                        ? 3
                        : 4)
            );
        });
        sorted.forEach((e) => {
            e.timeOfDay = Utils.earningsTimeOfDayMap[e.reportTimeOfDayCode];
            e.key = `${e.reportDateNextFiscalQuarter}-${e.reportTimeOfDayCode}-${e.symbol}`;
        });
        return _.uniq(sorted, false, (e) => e.key);
    },

    async getEarningsReleasesForSymbol({ symbol }) {
        check(symbol, String);
        await ServerUtils.runPremiumCheck(this);
        symbol = symbol.toUpperCase();
        const releases = await EarningsReleases.find(
            {
                symbol,
                ...companyConfirmedFilter,
            },
            {
                sort: {
                    reportDateNextFiscalQuarter: -1,
                    insertedDate: -1,
                },
            },
        ).fetchAsync();
        releases.forEach((e) => {
            e.timeOfDay = Utils.earningsTimeOfDayMap[e.reportTimeOfDayCode];
            e.key = `${e.reportDateNextFiscalQuarter}-${e.reportTimeOfDayCode}-${e.symbol}-${e.epsMeanEstimateNextFiscalQuarter}-${e.epsActualOneYearAgoFiscalQuarter}-${e.numEstimates}`;
        });
        return _.uniq(releases, false, (e) => e.key);
    },

    insertAltRatingScale: async function (
        firmNameStr,
        mainRatingString,
        mainRatingStringExactMatchBool,
        alternativeRatingString,
    ) {
        check(firmNameStr, String);
        check(mainRatingString, String);
        check(mainRatingStringExactMatchBool, Boolean);
        check(alternativeRatingString, String);

        var _user = await Meteor.userAsync();
        if (!_user) {
            throw new Meteor.Error("Please log in.");
        } else {
            var _dataImportPermissions =
                _user.permissions && _user.permissions.dataImports;
            var _canImportRatingScales =
                _dataImportPermissions &&
                _.contains(_dataImportPermissions, "canImportRatingScales");
            if (!_canImportRatingScales) {
                throw new Meteor.Error(
                    "You do not have permission to import rating scales.",
                );
            }
        }

        var _researchFirmQuery = {
            name: { $regex: firmNameStr },
        };
        var _firms =
            await ResearchCompanies.find(_researchFirmQuery).fetchAsync();

        var _firmId = _firms.length === 1 ? _firms[0]._id : null;
        if (_firmId) {
            console.log("the firm id is: ", _firmId);
            var _ratingScaleQuery = {
                firmRatingFullString: mainRatingStringExactMatchBool
                    ? mainRatingString
                    : { $regex: mainRatingString },
                researchFirmId: _firmId,
            };
            var _ratingScales =
                await RatingScales.find(_ratingScaleQuery).fetchAsync();

            var _ratingScaleId =
                _ratingScales.length === 1 ? _ratingScales[0]._id : null;
            if (_ratingScaleId) {
                console.log("rating scale id: ", _ratingScaleId);

                var _alternativeRatingScale = {
                    researchFirmId: _firmId,
                    type: "alternative",
                    ratingString: alternativeRatingString,
                    referenceRatingScaleId: _ratingScaleId,
                };

                if (
                    !(await RatingScales.findOneAsync(_alternativeRatingScale))
                ) {
                    var _newId = await RatingScales.insertAsync(
                        _alternativeRatingScale,
                    );
                    console.log("inserted id: ", _newId);
                }
            } else {
                console.log(
                    "cannot find exactly one rating scale with query: ",
                    _ratingScaleQuery,
                );
            }
        } else {
            console.log("cannot find firm with query: ", _researchFirmQuery);
        }

        return;
    },
    addNewSymbolMapping: async function (localStr, fromStr, universalStr) {
        var _obj = {
            symbolStr: localStr,
            from: fromStr,
            universalSymbolStr: universalStr,
        };
        if ((await SymbolMappings.find(_obj).countAsync()) == 0) {
            return await SymbolMappings.insertAsync(_obj);
        }
    },

    getRegressionPerformance: async function (
        symbol,
        maxRatingChangeDate,
        priceCheckDate,
    ) {
        check(symbol, String);
        check(maxRatingChangeDate, String);
        check(priceCheckDate, String);
        await ServerUtils.runPremiumCheck(this);
        console.log(
            "getRegressionPerformance",
            symbol,
            maxRatingChangeDate,
            priceCheckDate,
        );
        if (maxRatingChangeDate >= priceCheckDate) {
            throw new Meteor.Error(
                "the training end date must be before the price check date",
            );
        }

        const ratingChanges = await RatingChanges.find(
            { symbol, dateString: { $lte: priceCheckDate } },
            { sort: { dateString: 1 } },
        ).fetchAsync();
        if (ratingChanges.length === 0) {
            throw new Meteor.Error("no rating changes for " + symbol);
        }
        const firstRatingChangeDate = ratingChanges[0].dateString;
        if (firstRatingChangeDate >= maxRatingChangeDate) {
            throw new Meteor.Error(
                `the first rating change for ${symbol} is on ${firstRatingChangeDate}, after the training end date`,
            );
        }

        const ratingScales =
            await Utils.ratingChanges.getRatingScalesForRatingChanges(
                ratingChanges,
            );
        const ratingValues = new Map(
            ratingScales.map((scale) => [scale._id, scale.universalScaleValue]),
        );

        const prices = Utils.stockPrices.getPricesBetween(
            await ServerUtils.prices.getAllPrices(symbol),
            firstRatingChangeDate,
            priceCheckDate,
        );
        const hasPriceOn = (dateString) =>
            prices.some((p) => p.dateString === dateString);
        if (!hasPriceOn(maxRatingChangeDate) || !hasPriceOn(priceCheckDate)) {
            throw new Meteor.Error(
                `make sure there are prices for ${symbol} on ${maxRatingChangeDate} and ${priceCheckDate}`,
            );
        }

        const benchmarkSymbol = "SPY";
        const benchmarkPrices = Utils.stockPrices.getPricesBetween(
            await ServerUtils.prices.getAllPrices(benchmarkSymbol),
            firstRatingChangeDate,
            priceCheckDate,
        );

        const result = FirmScoring.analyzeFirmRatings({
            prices,
            benchmarkPrices,
            ratingChanges,
            ratingValues,
            trainEndDate: maxRatingChangeDate,
        });

        const firmNames = new Map(
            (
                await ResearchCompanies.find(
                    { _id: { $in: _.pluck(result.firms, "researchFirmId") } },
                    { fields: { name: 1 } },
                ).fetchAsync()
            ).map((firm) => [firm._id, firm.name]),
        );
        result.firms.forEach((firm) => {
            firm.name =
                firmNames.get(firm.researchFirmId) || firm.researchFirmId;
        });

        return {
            ...result,
            symbol,
            benchmarkSymbol: result.usesBenchmark ? benchmarkSymbol : null,
            px: prices,
        };
    },

    async getEarningsAnalysis(options) {
        check(options, {
            startDate: String,
            endDate: String,
            saleDelayInDays: Match.Maybe(Number),
            saleDelayInDaysFinal: Match.Maybe(Number),
            ratingChangesDelayInDays: Match.Maybe(Number),
            ratingChangesLookbackInDays: Match.Maybe(Number),
            isForecast: Match.Maybe(Boolean),
            advancePurchaseDays: Match.Maybe(Number),
            symbol: Match.Optional(String),
            includeHistory: Match.Optional(Boolean),
            bizDaysLookbackForHistory: Match.Optional(Number),
            emailResults: Match.Optional(Boolean),
            emailPostfix: Match.Optional(String),
        });

        await ServerUtils.runPremiumCheck(this);

        const start = performance.now();
        const getEmailText = () =>
            EJSON.stringify({
                options,
                ms: performance.now() - start,
            });

        const {
            startDate,
            endDate,
            saleDelayInDays = 5,
            saleDelayInDaysFinal = 10,
            ratingChangesDelayInDays = 5,
            ratingChangesLookbackInDays = 750,
            isForecast = false,
            advancePurchaseDays = 0,
            symbol,
            includeHistory = false,
            bizDaysLookbackForHistory = 500,
            emailResults = false,
            emailPostfix = "",
        } = options;

        const fileName = `${startDate}_${endDate}_${advancePurchaseDays + saleDelayInDays}_${saleDelayInDaysFinal}-${emailPostfix}.csv`;

        console.log("getEarningsAnalysis", {
            startDate,
            endDate,
            saleDelayInDays,
            saleDelayInDaysFinal,
            ratingChangesDelayInDays,
            ratingChangesLookbackInDays,
            isForecast,
            advancePurchaseDays,
            symbol,
            includeHistory,
            bizDaysLookbackForHistory,
            emailResults,
            fileName,
        });

        const validRatingScaleIDsMap =
            await ServerUtils.getNumericRatingScalesMap();

        const expectedReleasesQuery = {
            $and: [
                {
                    reportDateNextFiscalQuarter: {
                        $gte: Utils.convertToNumberDate(startDate),
                        $lte: Utils.convertToNumberDate(endDate),
                    },
                    ...companyConfirmedFilter,
                    ...nonCanadaFilter,
                },
                {
                    // point-in-time: snapshots first seen by endDate. legacy releases lack
                    // `insertedDateStr`, so fall back to `asOf`, allowing 2 extra days because
                    // their `asOf` moves to the next day right after release if the latest
                    // release isn't in the API yet
                    $or: [
                        { insertedDateStr: { $lte: endDate } },
                        {
                            insertedDateStr: { $exists: false },
                            asOf: { $lte: Utils.businessAdd(endDate, 2) },
                        },
                    ],
                },
            ],
        };

        if (symbol) {
            expectedReleasesQuery.$and.push({ symbol });
        }
        if (isForecast) {
            expectedReleasesQuery.$and.push({
                $or: [
                    {
                        reportDateNextFiscalQuarter:
                            Utils.convertToNumberDate(startDate),
                        // after market close
                        reportTimeOfDayCode: { $in: [1] },
                    },
                    {
                        reportDateNextFiscalQuarter:
                            Utils.convertToNumberDate(endDate),
                        // before or during open
                        reportTimeOfDayCode: { $in: [2, 3] },
                    },
                ],
            });
        }

        // these are the expected earnings releases within the requested date range
        const expectedEarningsReleases = await EarningsReleases.find(
            expectedReleasesQuery,
            {
                sort: { asOf: -1 },
            },
        ).fetchAsync();

        if (expectedEarningsReleases.length === 0) {
            if (symbol) {
                console.log("cannot find expected release for", symbol);
            }
            return [];
        }

        console.log(
            "expectedEarningsReleases",
            expectedEarningsReleases.length,
            EJSON.stringify(expectedReleasesQuery),
        );

        if (includeHistory) {
            const symbols = _.uniq(_.pluck(expectedEarningsReleases, "symbol"));
            const startDateForHistory = Utils.businessAdd(
                startDate,
                -bizDaysLookbackForHistory,
            );
            const historicalRows = [];
            for (const s of symbols) {
                const reportDates =
                    await ServerUtils.earningsReleases.getHistory(
                        s,
                        startDateForHistory,
                        endDate,
                    );
                const lastQuarter = _.max(
                    _.pluck(reportDates, "endDateNextFiscalQuarter"),
                );

                for (const {
                    reportDateNextFiscalQuarter: reportDate,
                    endDateNextFiscalQuarter: quarter,
                } of reportDates) {
                    const dateString = Utils.convertToStringDate(reportDate);
                    const isLastReportDate = quarter === lastQuarter;
                    const result = await Meteor.callAsync(
                        "getEarningsAnalysis",
                        _.extend({}, options, {
                            symbol: s,
                            startDate: dateString,
                            endDate: dateString,
                            isForecast: isForecast && isLastReportDate,
                            emailResults: false,
                            includeHistory: false,
                        }),
                    );
                    historicalRows.push(...result);
                }
            }

            if (emailResults) {
                await ServerUtils.emailCSV(
                    ServerUtils.earningsReleases.processRowsForCSV(
                        historicalRows,
                    ),
                    fileName,
                    fileName,
                    getEmailText(),
                );
            }

            return historicalRows;
        }

        const expectedMap = new Map();
        const uniqueExpectedEarningsReleases = expectedEarningsReleases.filter(
            (e) => {
                const { symbol, asOf, reportDateNextFiscalQuarter } = e;

                if (expectedMap.has(symbol)) {
                    return false;
                }

                // see note above in `expectedReleasesQuery` for why `subtract` is needed
                const asOfFormatted = Utils.convertToNumberDate(
                    Utils.businessAdd(asOf, -2),
                );
                if (asOfFormatted <= reportDateNextFiscalQuarter) {
                    expectedMap.set(symbol, e);
                    return true;
                }
            },
        );
        if (uniqueExpectedEarningsReleases.length === 0) {
            // todo: address this
            console.log(
                "NO uniqueExpectedEarningsReleases",
                expectedEarningsReleases,
            );
            return [];
        }

        const actualReleasesQuery = {
            $or: uniqueExpectedEarningsReleases.map((e) => {
                const {
                    endDateNextFiscalQuarter,
                    symbol,
                    /**
                     * the asOf date of the actual release should be after the expected release date
                     */
                    reportDateNextFiscalQuarter: minAsOfDate,
                } = e;

                return {
                    symbol,
                    endDateNextFiscalQuarter: Utils.dateRangeAround(
                        Utils.addCalendarDays(endDateNextFiscalQuarter, 90),
                        45,
                    ),
                    asOf: { $gt: Utils.convertToStringDate(minAsOfDate) },
                };
            }),
        };
        const actualEarningsReleases = await EarningsReleases.find(
            actualReleasesQuery,
            {
                sort: { asOf: 1 },
                ...(symbol && { limit: 1 }),
            },
        ).fetchAsync();
        const actualMap = new Map();
        const uniqueActualEarningsReleases = actualEarningsReleases.filter(
            (e) => {
                const { symbol } = e;
                if (actualMap.has(symbol)) {
                    return;
                }
                actualMap.set(symbol, e);
                return true;
            },
        );

        const expectedSymbols = _.pluck(
            uniqueExpectedEarningsReleases,
            "symbol",
        );
        const actualSymbols = _.pluck(uniqueActualEarningsReleases, "symbol");
        console.log(
            "cannot find a corresponding earnings release for expected: ",
            _.difference(expectedSymbols, actualSymbols),
        );

        const results = [];

        const getRateOfChange = (exp, act) => {
            if (_.isNumber(exp) && _.isNumber(act)) {
                if (exp === act) {
                    return 0;
                }
                if (act === 0) {
                    return exp / Math.abs(exp);
                }
                const diff = exp - act;
                return diff / Math.abs(act);
            }
        };

        for (const e of isForecast
            ? uniqueExpectedEarningsReleases
            : uniqueActualEarningsReleases) {
            const { symbol } = e;

            const expectedE = expectedMap.get(symbol);
            const actualE = actualMap.get(symbol);

            await expectedE.adjustForSplits();
            if (actualE) {
                await actualE.adjustForSplits();
            }

            // todo: when have 1 year history of nasdaq, can use lastYearRptDt to look up the lastYearEPS
            const actualEps = actualE?.epsActualPreviousFiscalQuarter;
            const expectedEpsNextQt = actualE?.epsMeanEstimateNextFiscalQuarter;

            const reportDate = expectedE.reportDateNextFiscalQuarter;

            const expectedAsOf = expectedE.asOf;
            const {
                reportTimeOfDayCode,
                insertedDate,
                epsMeanEstimateNextFiscalQuarter: expectedEps,
                epsActualPreviousFiscalQuarter,
                epsActualOneYearAgoFiscalQuarter,
                endDateNextFiscalQuarter,
                companyName,
            } = expectedE;

            const firstEverExpectation = await EarningsReleases.findOneAsync(
                {
                    symbol,
                    endDateNextFiscalQuarter,
                },
                {
                    sort: { asOf: 1 },
                    fields: {
                        epsMeanEstimateNextFiscalQuarter: 1,
                        asOf: 1,
                        insertedDate: 1,
                        symbol: 1,
                    },
                },
            );
            await firstEverExpectation.adjustForSplits();
            const {
                epsMeanEstimateNextFiscalQuarter: originalEpsExpectation,
                asOf: originalAsOfExpectation,
                insertedDate: originalInsertedDateExpectation,
            } = firstEverExpectation;
            const firstEpsExpDate = originalInsertedDateExpectation
                ? moment(originalInsertedDateExpectation).format(YYYY_MM_DD)
                : originalAsOfExpectation;

            const isAfterMarketClose = reportTimeOfDayCode === 1;
            // todo: buy in advance, need to modify asOf in `expectedReleasesQuery`
            // const purchaseDate = expectedE.getPurchaseDate(advancePurchaseDays + (isForecast ? 1 : 0));
            const purchaseDate = expectedE.getPurchaseDate(advancePurchaseDays);
            const saleDate1 = expectedE.getSaleDate(0);
            const saleDate2 = Utils.businessAdd(saleDate1, saleDelayInDays);
            const saleDate3 = Utils.businessAdd(
                saleDate1,
                saleDelayInDaysFinal,
            );

            const vooPrices = await ServerUtils.prices.getAllPrices("VOO");
            const vooOpenPriceOnPurchaseDate =
                await Utils.stockPrices.getPriceOnDay(
                    vooPrices,
                    purchaseDate,
                    "open",
                );
            const vooSMA50Date = Utils.businessAdd(purchaseDate, -50);
            const vooSMA50DaysAgo = Utils.stockPrices.getSimpleRollingPx(
                vooPrices,
                vooSMA50Date,
                10,
                !isForecast,
            );
            const vooSMA200Date = Utils.businessAdd(purchaseDate, -200);
            const vooSMA200DaysAgo = Utils.stockPrices.getSimpleRollingPx(
                vooPrices,
                vooSMA200Date,
                10,
                !isForecast,
            );
            const vooSMA = Utils.stockPrices.getSimpleRollingPx(
                vooPrices,
                purchaseDate,
                10,
                !isForecast,
            );

            const inc50Price = vooOpenPriceOnPurchaseDate / vooSMA50DaysAgo;
            const inc200Price = vooOpenPriceOnPurchaseDate / vooSMA200DaysAgo;
            const inc50SMA = vooSMA / vooSMA50DaysAgo;
            const inc200SMA = vooSMA / vooSMA200DaysAgo;

            const prices = await ServerUtils.prices.getAllPrices(symbol);
            const purchasePrice = await Utils.stockPrices.getPriceOnDay(
                prices,
                purchaseDate,
            );
            const purchasePriceSMA50 = Utils.stockPrices.getSimpleRollingPx(
                prices,
                purchaseDate,
                50,
                !isForecast,
            );
            const purchasePriceSMA200 = Utils.stockPrices.getSimpleRollingPx(
                prices,
                purchaseDate,
                200,
                !isForecast,
            );
            const salePrice1 = await Utils.stockPrices.getPriceOnDay(
                prices,
                saleDate1,
            );
            const salePrice2 = await Utils.stockPrices.getPriceOnDay(
                prices,
                saleDate2,
            );
            const salePrice3 = await Utils.stockPrices.getPriceOnDay(
                prices,
                saleDate3,
            );

            const ratingChangesCutoffDate = Utils.businessAdd(
                purchaseDate,
                -ratingChangesDelayInDays,
            );
            const ratingChangesEarliestDate = Utils.businessAdd(
                purchaseDate,
                -ratingChangesDelayInDays - ratingChangesLookbackInDays,
            );
            const ratingChanges = await ServerUtils.getLatestRatings(
                symbol,
                ratingChangesEarliestDate,
                // todo: if isForecast is true, ignore the ratingChangesCutoffDate
                ratingChangesCutoffDate,
                validRatingScaleIDsMap,
            );
            const sumOfDatesMs = Utils.sum(
                ratingChanges.map((r) => moment(r.dateString).valueOf()),
            );
            const averageRatingChangeDate = moment(
                sumOfDatesMs / ratingChanges.length,
            ).format(YYYY_MM_DD);
            const ratings = ratingChanges.map((rc) =>
                validRatingScaleIDsMap.get(rc.newRatingId),
            );
            const avgRating = Utils.avg(ratings);

            const altRatingsWithAdjRatings =
                await ServerUtils.getAltAdjustedRatings(
                    ratingChanges,
                    prices,
                    purchaseDate,
                );
            const altAvgRatingWithAdjRatings = Utils.avg(
                altRatingsWithAdjRatings,
            );

            let numRecentUpgrades;
            let numRecentDowngrades;
            let priorSaleDate;
            let priorSalePrice;
            let priorSalePriceSMA50;
            let priorSalePriceSMA200;
            const priorConfirmedRelease =
                await expectedE.getQuarterlyReleaseAtOffset(-1);
            if (priorConfirmedRelease) {
                const priorPurchaseDate =
                    priorConfirmedRelease.getPurchaseDate(advancePurchaseDays);
                priorSaleDate =
                    priorConfirmedRelease.getSaleDate(saleDelayInDaysFinal);
                priorSalePrice = await Utils.stockPrices.getPriceOnDay(
                    prices,
                    priorSaleDate,
                );
                priorSalePriceSMA50 = Utils.stockPrices.getSimpleRollingPx(
                    prices,
                    priorSaleDate,
                    50,
                );
                priorSalePriceSMA200 = Utils.stockPrices.getSimpleRollingPx(
                    prices,
                    priorSaleDate,
                    200,
                );
                const priorCutoffDateForRatingChanges = Utils.businessAdd(
                    priorPurchaseDate,
                    -ratingChangesDelayInDays,
                );
                const newRatingChangesStartDate = Utils.businessAdd(
                    priorCutoffDateForRatingChanges,
                    1,
                );
                const ratingChangesSinceLastEarningsRelease =
                    await ServerUtils.getLatestRatings(
                        symbol,
                        newRatingChangesStartDate,
                        ratingChangesCutoffDate,
                    );
                numRecentUpgrades = 0;
                numRecentDowngrades = 0;
                for (const rc of ratingChangesSinceLastEarningsRelease) {
                    if (await ServerUtils.ratingChanges.isUpgrade(rc)) {
                        numRecentUpgrades++;
                    } else if (
                        await ServerUtils.ratingChanges.isDowngrade(rc)
                    ) {
                        numRecentDowngrades++;
                    }
                }
            }

            const data = {
                insertedDate,
                symbol,
                companyName,
                expectedEps,
                actualEps,
                expectedEpsNextQt,
                reportDate,
                expectedAsOf,
                endDateNextFiscalQuarter,
                originalEpsExpectation,
                pctExpEpsOverOriginalEpsExpectation: getRateOfChange(
                    expectedEps,
                    originalEpsExpectation,
                ),
                originalAsOfExpectation: firstEpsExpDate,

                isAfterMarketClose,
                purchaseDate,
                saleDate1,
                saleDate2,
                saleDate3,
                priorSaleDate,
                ratingChangesCutoffDate,
                avgRating,
                numRatings: ratings.length,
                numRecentDowngrades,
                numRecentUpgrades,
                averageRatingChangeDate,
                altAvgRatingWithAdjRatings,

                epsActualPreviousFiscalQuarter,
                pctExpEpsOverPrevQt: getRateOfChange(
                    expectedEps,
                    epsActualPreviousFiscalQuarter,
                ),
                epsActualOneYearAgoFiscalQuarter,
                pctExpEpsOverOneYearAgo: getRateOfChange(
                    expectedEps,
                    epsActualOneYearAgoFiscalQuarter,
                ),

                purchasePrice,
                purchasePriceSMA50,
                purchasePriceSMA200,
                salePrice1,
                salePrice2,
                salePrice3,
                priorSalePrice,
                priorSalePriceSMA50,
                priorSalePriceSMA200,

                vooOpenPriceOnPurchaseDate,
                vooSMA,
                vooSMA50DaysAgo,
                vooSMA200DaysAgo,

                inc50Price,
                inc200Price,
                inc50SMA,
                inc200SMA,
            };
            results.push(data);
        }

        return results;
    },
});

Accounts.onCreateUser(function (options, user) {
    var _createdUser = user;

    //set premium to false no matter what
    _createdUser.premium = false;
    _createdUser.permissions = {};
    _createdUser.showDataImportsTab = false;

    return _createdUser;
});

Meteor.methods({
    async getSimilarSymbols(symbol) {
        check(symbol, String);

        if (symbol.length < 1) return [];

        const symbols = await Stocks.find(
            {
                _id: { $regex: symbol.toUpperCase() },
            },
            {
                fields: { _id: 1 },
                limit: 25,
            },
        ).fetchAsync();
        return _.pluck(symbols, "_id");
    },

    async checkIfSymbolExists(symbol) {
        check(symbol, String);

        try {
            console.log("getting yahoo finance quote for symbol", symbol);
            const quote = await yahooFinance.quote(symbol);
            if (quote) return true;
        } catch (e) {
            // symbol not found in Yahoo Finance
        }

        return false;
    },

    async insertNewStockSymbols(symbolsArray) {
        check(symbolsArray, [String]);

        const result = {};
        const symbols = symbolsArray.map((s) => s.toUpperCase());
        console.log("insertNewStockSymbols", symbols);

        // Look up all symbols in one query
        const existingSymbols = new Set(
            await Stocks.rawCollection().distinct("_id", {
                _id: { $in: symbols },
            }),
        );

        // Process all symbols in one pass
        for (const symbol of symbols) {
            if (existingSymbols.has(symbol)) {
                result[symbol] = true;
            } else {
                const exists = await Meteor.callAsync(
                    "checkIfSymbolExists",
                    symbol,
                );
                if (exists) {
                    await Stocks.insertAsync({ _id: symbol });
                }
                result[symbol] = exists;
            }
        }

        return result;
    },
});
