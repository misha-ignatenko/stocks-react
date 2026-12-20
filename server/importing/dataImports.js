import { check, Match } from "meteor/check";
import _ from "underscore";
import { Meteor } from "meteor/meteor";
import { Email } from "../email";
import { ServerUtils } from "../utils";
import { Utils } from "../../lib/utils";
import {
    SymbolMappings,
    EarningsReleases,
    MarketCaps,
    ActualEarnings,
} from "../../lib/collections";

Meteor.methods({
    async importEarningsReleasesFromNasdaq({
        startDate,
        businessDaysAhead = 15,
    }) {
        check(startDate, String); // YYYY-MM-DD
        check(businessDaysAhead, Match.Optional(Number));
        await ServerUtils.runPremiumCheck(this);

        const startTime = Date.now();

        const dates = [];
        for (let i = 0; i <= businessDaysAhead; i++) {
            dates.push(Utils.businessAdd(startDate, i));
        }

        const timeMap = {
            "time-pre-market": 2,
            "time-after-hours": 1,
            "time-during-market": 3,
            "time-not-supplied": 4,
        };
        const monthStrToNum = {
            Jan: 1,
            Feb: 2,
            Mar: 3,
            Apr: 4,
            May: 5,
            Jun: 6,
            Jul: 7,
            Aug: 8,
            Sep: 9,
            Oct: 10,
            Nov: 11,
            Dec: 12,
        };
        const parseEps = (str) => {
            if (!str || str === "N/A") return null;
            const negative = str.startsWith("(");
            const num = parseFloat(str.replace(/[$(),]/g, ""));
            return isNaN(num) ? null : negative ? -num : num;
        };

        const asOf = Utils.todaysDate();
        const lastModified = new Date();
        const statsByDate = {};
        const symbolsToInsert = new Set();

        for (const date of dates) {
            const dateStats = {
                numInserted: 0,
                numUpdated: 0,
                numSkipped: 0,
                numActualsInserted: 0,
                numActualsUpdated: 0,
            };
            try {
                const url = `https://api.nasdaq.com/api/calendar/earnings?date=${date}`;
                console.log("importEarningsReleasesFromNasdaq fetching", url);
                const response = await fetch(url, {
                    headers: {
                        "User-Agent": "Mozilla/5.0",
                        Accept: "application/json",
                    },
                });
                const json = await response.json();
                const rows = json?.data?.rows ?? [];
                const reportDateNextFiscalQuarter =
                    Utils.convertToNumberDate(date);

                for (const row of rows) {
                    try {
                        const {
                            symbol,
                            time,
                            epsForecast,
                            fiscalQuarterEnding,
                            noOfEsts,
                            lastYearEPS,
                            lastYearRptDt,
                            name,
                            marketCap,
                        } = row;
                        if (!symbol) {
                            dateStats.numSkipped++;
                            continue;
                        }

                        const reportTimeOfDayCode = timeMap[time];
                        if (reportTimeOfDayCode === undefined)
                            throw new Error(`unknown time value: ${time}`);
                        const epsMeanEstimateNextFiscalQuarter =
                            parseEps(epsForecast);
                        const epsActualOneYearAgoFiscalQuarter =
                            parseEps(lastYearEPS);
                        const numEstimates =
                            noOfEsts === "N/A" ? null : parseInt(noOfEsts);
                        const parsedMarketCap = marketCap
                            ? parseInt(marketCap.replace(/[$,]/g, ""))
                            : null;
                        const parsedLastYearRptDt =
                            lastYearRptDt && lastYearRptDt !== "N/A"
                                ? lastYearRptDt
                                : null;

                        let endDateNextFiscalQuarter = null;
                        if (
                            fiscalQuarterEnding &&
                            fiscalQuarterEnding !== "N/A"
                        ) {
                            const [monthStr, yearStr] =
                                fiscalQuarterEnding.split("/");
                            const monthNum = monthStrToNum[monthStr] ?? null;
                            const year = yearStr ? parseInt(yearStr) : null;
                            if (monthNum && year) {
                                const lastDay = new Date(
                                    year,
                                    monthNum,
                                    0,
                                ).getDate();
                                endDateNextFiscalQuarter = parseInt(
                                    `${year}${String(monthNum).padStart(2, "0")}${String(lastDay).padStart(2, "0")}`,
                                );
                            }
                        }

                        const mainRecord = {
                            symbol,
                            asOf,
                            lastModified,
                            reportDateNextFiscalQuarter,
                            endDateNextFiscalQuarter,
                            reportTimeOfDayCode,
                            epsMeanEstimateNextFiscalQuarter,
                            epsActualOneYearAgoFiscalQuarter,
                            companyName: name ?? null,
                            numEstimates: isNaN(numEstimates)
                                ? null
                                : numEstimates,
                            lastYearRptDt: parsedLastYearRptDt,
                            reportSourceFlag: 1,
                            source: "nasdaq",
                        };
                        const matchingIDs =
                            await getMatchingEarningsReleaseIDs(mainRecord);
                        if (matchingIDs.length) {
                            for (const id of matchingIDs) {
                                await EarningsReleases.updateAsync(id, {
                                    $set: { asOf, lastModified },
                                });
                            }
                            dateStats.numUpdated++;
                            symbolsToInsert.add(symbol);
                        } else {
                            const insertedId =
                                await EarningsReleases.insertAsync({
                                    ...mainRecord,
                                    insertedDate: lastModified,
                                    insertedDateStr: asOf,
                                });
                            dateStats.numInserted++;
                            symbolsToInsert.add(symbol);
                            matchingIDs.push(insertedId);
                        }

                        const parsedActualEps = parseEps(row.eps);
                        const parsedSurprise =
                            !row.surprise || row.surprise === "N/A"
                                ? null
                                : parseFloat(row.surprise);
                        if (
                            parsedActualEps !== null ||
                            (parsedSurprise !== null && !isNaN(parsedSurprise))
                        ) {
                            const surpriseValue = isNaN(parsedSurprise)
                                ? null
                                : parsedSurprise;
                            const existing = await ActualEarnings.findOneAsync({
                                earningsReleaseIDs: { $in: matchingIDs },
                            });
                            if (existing) {
                                await ActualEarnings.updateAsync(existing._id, {
                                    $addToSet: {
                                        earningsReleaseIDs: {
                                            $each: matchingIDs,
                                        },
                                    },
                                    $set: {
                                        eps: parsedActualEps,
                                        surprise: surpriseValue,
                                        lastModified,
                                    },
                                });
                                dateStats.numActualsUpdated++;
                            } else {
                                await ActualEarnings.insertAsync({
                                    earningsReleaseIDs: matchingIDs,
                                    eps: parsedActualEps,
                                    surprise: surpriseValue,
                                    lastModified,
                                    insertedDate: lastModified,
                                    insertedDateStr: asOf,
                                });
                                dateStats.numActualsInserted++;
                            }
                        }

                        const marketCapValue = isNaN(parsedMarketCap)
                            ? null
                            : parsedMarketCap;
                        if (marketCapValue !== null) {
                            await MarketCaps.upsertAsync(
                                { symbol, asOf, marketCap: marketCapValue },
                                {
                                    $set: {
                                        lastModified,
                                    },
                                    $setOnInsert: {
                                        symbol,
                                        marketCap: marketCapValue,
                                        asOf,
                                        insertedDate: lastModified,
                                        insertedDateStr: asOf,
                                        source: "nasdaq",
                                    },
                                },
                            );
                        }
                    } catch (error) {
                        console.log(
                            "importEarningsReleasesFromNasdaq entry error",
                            row?.symbol,
                            error.message,
                        );
                        dateStats.numSkipped++;
                    }
                }
            } catch (error) {
                dateStats.error = error.toString();
            }
            statsByDate[date] = dateStats;
        }

        await Meteor.callAsync(
            "insertNewStockSymbols",
            Array.from(symbolsToInsert),
        );

        const durationSeconds = Math.round((Date.now() - startTime) / 1000);
        console.log(
            "importEarningsReleasesFromNasdaq done",
            statsByDate,
            `${durationSeconds}s`,
        );
        const lines = Object.entries(statsByDate)
            .map(
                ([date, s]) =>
                    `${date}: +${s.numInserted} ins, ${s.numUpdated} upd, ${s.numSkipped} skip, +${s.numActualsInserted} act ins, ${s.numActualsUpdated} act upd${s.error ? `, ERROR: ${s.error}` : ""}`,
            )
            .join("\n");
        await Email.send({
            subject: `DONE getting earnings releases (nasdaq, ${startDate}, +${businessDaysAhead}bd)`,
            text: `${new Date().toISOString()}\nDuration: ${durationSeconds}s\n\n${lines}`,
        });
        return statsByDate;
    },
});

function _convertQuandlZEAfieldName(zeaFieldName) {
    /*PER_END_DATE_FR0 : The end date of the most recently reported fiscal year. (YYYYMMDD)
         endDateMostRecentFiscalYear

         PER_END_DATE_QR1 : The end date of the next fiscal quarter to be reported. (YYYYMMDD)
         endDateNextFiscalQuarter

         EPS_MEAN_EST_QR1 : The Zacks consensus estimated earnings per share (EPS) for the next fiscal quarter to be reported, calculated as the arithmetic mean of all individual sell-side EPS estimates, using the Zacks proprietary BNRI accounting methodology.
         epsMeanEstimateNextFiscalQuarter

         EXP_RPT_DATE_QR1 : The expected report date for the next fiscal quarter's earnings. (QR1) (YYYYMMDD)
         reportDateNextFiscalQuarter

         EXP_RPT_DATE_QR2 : The expected report date for the fiscal quarter after the next fiscal quarter. (QR2) (YYYYMMDD)
         reportDateNextNextFiscalQuarter

         EXP_RPT_DATE_FR1 : The expected report date for the next fiscal year's earnings. (FR1) (YYYYMMDD)
         reportDateNextFiscalYear

         LATE_LAST_FLAG : Indicates whether the report is late and by how long. Values in this field will be one of the following: 0 (not late), 1 (more that 3 days late), 2 (more than 20 days late) or 3 (Unknown).
         lateMostRecentReportFlag

         SOURCE_FLAG : Indicates whether the expected report date comes from a company issued confirmation or from a Zacks mathematical algorithm. Values in this field will be one of the following: 1 (Company confirmed), 2 (Estimated based on algorithm) or 3 (Unknown). This field only applies to the next expected quarterly report date. Expected report dates for fiscal periods further out are considered "Estimated" until company confirmations are received for those dates.
         reportSourceFlag

         TIME_OF_DAY_CODE : Indicates the time of day when the earnings announcement is expected. Values in this field will be one of the following: 1 (After market close), 2 (Before the open), 3 (During market trading) or 4 (Unknown).
         reportTimeOfDayCode

         EPS_ACT_QR0 : Actual earnings per share (EPS) for the prior (mostly recently reported) fiscal quarter (QR-0)
         epsActualPreviousFiscalQuarter

         PER_END_DATE_QR0 : The end date of the prior (most recently reported) fiscal quarter (QR0) (YYYYMMDD)
         endDatePreviousFiscalQuarter

         EPS_ACT_QRM3 : Actual earnings per share (EPS) for the one year prior fiscal quarter (QR-3)
         epsActualOneYearAgoFiscalQuarter

         PER_END_DATE_QRM3 : Period end date for the one year prior fiscal quarter (QR-3) (YYYYMMDD)
         endDateOneYearAgoFiscalQuarter

         m_ticker: Zacks proprietary master ticker or trading symbol

         ticker: Exchange ticker or trading symbol

         comp_name: Zacks abbreviated company name

         comp_name_2: Full proper company name

         exchange: Exchange traded

         currency_code: Currency code

         street_mean_est_qr1: Zacks consensus estimated earnings per share (EPS) for the next fiscal quarter to be reported, calculated as the arithmetic mean of all individual sell-side EPS estimates, using the Zacks Street accounting methodology.

         exp_rpt_date_fr2: Expected report date for the fiscal year after the next fiscal year to be reported (FR2)

         late_last_desc: Late last description - Indicates whether the report is late and by how long. Values in this field will be one of the following for each record: "Not Late", "More than 3 days late", "More than 20 days late" or "Unknown".

         source_desc: Indicates whether the expected report date comes from a company issued confirmation or from a Zacks mathematical algorithm. Values in this field will be one of the following for each record: "Company" or "Estimated". This field only applies to the next expected quarterly report date, EXP_RPT_DATE_QR1 column. Expected report dates for fiscal periods further out are considered "Estimated" if/until company confirmations are received for those dates

         time_of_day_desc: Time of day description - Indicates the time of day when the earnings announcement is expected. Values in this field will be one of the following for each record: "After market close", "Before the open", "During market trading" or "Unknown"

         */
    var _fieldNameToReturn;

    if (zeaFieldName === "PER_END_DATE_FR0") {
        _fieldNameToReturn = "endDateMostRecentFiscalYear";
    } else if (zeaFieldName === "PER_END_DATE_QR1") {
        _fieldNameToReturn = "endDateNextFiscalQuarter";
    } else if (zeaFieldName === "EPS_MEAN_EST_QR1") {
        _fieldNameToReturn = "epsMeanEstimateNextFiscalQuarter";
    } else if (zeaFieldName === "EXP_RPT_DATE_QR1") {
        _fieldNameToReturn = "reportDateNextFiscalQuarter";
    } else if (zeaFieldName === "EXP_RPT_DATE_QR2") {
        _fieldNameToReturn = "reportDateNextNextFiscalQuarter";
    } else if (zeaFieldName === "EXP_RPT_DATE_FR1") {
        _fieldNameToReturn = "reportDateNextFiscalYear";
    } else if (zeaFieldName === "LATE_LAST_FLAG") {
        _fieldNameToReturn = "lateMostRecentReportFlag";
    } else if (zeaFieldName === "SOURCE_FLAG") {
        _fieldNameToReturn = "reportSourceFlag";
    } else if (zeaFieldName === "TIME_OF_DAY_CODE") {
        _fieldNameToReturn = "reportTimeOfDayCode";
    } else if (zeaFieldName === "EPS_ACT_QR0") {
        _fieldNameToReturn = "epsActualPreviousFiscalQuarter";
    } else if (zeaFieldName === "PER_END_DATE_QR0") {
        _fieldNameToReturn = "endDatePreviousFiscalQuarter";
    } else if (zeaFieldName === "EPS_ACT_QRM3") {
        _fieldNameToReturn = "epsActualOneYearAgoFiscalQuarter";
    } else if (zeaFieldName === "PER_END_DATE_QRM3") {
        _fieldNameToReturn = "endDateOneYearAgoFiscalQuarter";
    } else if (zeaFieldName === "AS_OF") {
        _fieldNameToReturn = "asOf";
    } else if (zeaFieldName === "M_TICKER") {
        return "altSymbol";
    } else if (zeaFieldName === "TICKER") {
        return "symbol";
    } else if (zeaFieldName === "COMP_NAME") {
        return "companyName";
    } else if (zeaFieldName === "COMP_NAME_2") {
        return "altCompanyName";
    } else if (zeaFieldName === "EXCHANGE") {
        return "exchange";
    } else if (zeaFieldName === "CURRENCY_CODE") {
        return "currencyCode";
    } else if (zeaFieldName === "STREET_MEAN_EST_QR1") {
        return "streetMeanEstimateNextFiscalQuarter";
    } else if (zeaFieldName === "EXP_RPT_DATE_FR2") {
        return "reportDateNextNextFiscalYear";
    } else if (zeaFieldName === "LATE_LAST_DESC") {
        return "lateLastDescription";
    } else if (zeaFieldName === "SOURCE_DESC") {
        return "sourceDescription";
    } else if (zeaFieldName === "TIME_OF_DAY_DESC") {
        return "timeOfDayDescription";
    }

    return _fieldNameToReturn;
}

async function getMatchingEarningsReleaseIDs(earningsRelease) {
    const fieldsToOmit = [
        "asOf",
        "lastModified",
        "lastModifiedBy",
        "insertedDate",
        "insertedDateStr",
    ];
    const query = _.omit(earningsRelease, fieldsToOmit);
    return (
        await EarningsReleases.find(query, { fields: { _id: 1 } }).fetchAsync()
    ).map(({ _id }) => _id);
}

async function _getUniversalSymbolFromEarningsReleaseSymbol(earnRelSymbol) {
    var _query = {
        from: "earnings_release",
        symbolStr: earnRelSymbol,
    };
    if ((await SymbolMappings.find(_query).countAsync()) === 1) {
        return (await SymbolMappings.findOneAsync(_query)).universalSymbolStr;
    } else {
        return earnRelSymbol;
    }
}

async function _getUniversalSymbolFromRatingChangeSymbol(ratingChangeSymbol) {
    var _query = {
        from: "rating_change",
        symbolStr: ratingChangeSymbol,
    };
    if ((await SymbolMappings.find(_query).countAsync()) === 1) {
        return (await SymbolMappings.findOneAsync(_query)).universalSymbolStr;
    } else {
        return ratingChangeSymbol;
    }
}
