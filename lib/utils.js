import { Meteor } from "meteor/meteor";
import _ from "underscore";
import moment from "moment-timezone";
const momentBiz = require("moment-business-days");
import { Settings, RatingScales } from "../lib/collections";

// Function to generate a unique key for memoization
const generateKey = (...args) => args.join(",");

// Memoize function with a time limit
const memoizeWithTimeout = (func, timeout) => {
    const memoized = _.memoize(func, generateKey);

    // Override the original memoized function
    const memoizedWithTimeout = (...args) => {
        const key = generateKey(...args);

        // Check if the result is already memoized
        if (_.has(memoized, key)) {
            // If the result is still valid, return it
            return memoized[key];
        }

        // Call the original function and memoize the result
        const result = func(...args);
        memoized[key] = result;

        // Schedule cache deletion after the specified timeout
        Meteor.setTimeout(() => {
            delete memoized[key];
        }, timeout);

        return result;
    };

    return memoizedWithTimeout;
};

const isBusinessDay = memoizeWithTimeout(
    (dateString) => {
        return momentBiz(dateString).isBusinessDay();
    },
    30 * 60 * 1000,
); // 30 min

const businessAdd = memoizeWithTimeout(
    (dateString, daysToAdd) => {
        return momentBiz(dateString)
            .businessAdd(daysToAdd)
            .format(Utils.dateFormat);
    },
    30 * 60 * 1000,
); // 30 min

const settingsQuery = { type: "main" };
const getSetting = async (setting) => {
    console.log("will go into the db", setting);
    const settingsObject = await Settings.findOneAsync(settingsQuery, {
        fields: { [setting]: 1 },
    });
    let s = settingsObject;
    setting.split(".").forEach((interimField) => {
        if (_.isObject(s) && _.has(s, interimField)) {
            s = s[interimField];
        } else {
            s = undefined;
        }
    });
    return s;
};

const cache = {};
function cacheFor(fn, duration) {
    const cacheKey = [fn, duration].toString();
    cache[cacheKey] = new Map();

    return async function (...args) {
        const key = JSON.stringify(args);

        if (_.last(args)?.doRefresh) {
            cache[cacheKey].delete(key);
        }

        const cachedValue = cache[cacheKey].get(key);
        if (cache[cacheKey].has(key)) {
            return cachedValue;
        } else {
            const result = await fn(...args);

            setTimeout(() => {
                cache[cacheKey].delete(key);
            }, duration);

            cache[cacheKey].set(key, result);

            return result;
        }
    };
}
function getAllCache() {
    return cache;
}

const _constantFeatureValue = 60;

const avgDaysInYear = (365 * 3 + 366 * 1) / 4;
const avgDaysInQuarter = avgDaysInYear / 4;

// source: https://stackoverflow.com/questions/15547198/export-html-table-to-csv-using-vanilla-javascript
// Quick and simple export target #table_id into a csv
function download_table_as_csv(table_id, separator = ",") {
    // Select rows from table_id
    var rows = document.querySelectorAll("table#" + table_id + " tr");
    // Construct csv
    var csv = [];
    for (var i = 0; i < rows.length; i++) {
        var row = [],
            cols = rows[i].querySelectorAll("td, th");
        for (var j = 0; j < cols.length; j++) {
            // Clean innertext to remove multiple spaces and jumpline (break csv)
            var data = cols[j].innerText
                .replace(/(\r\n|\n|\r)/gm, "")
                .replace(/(\s\s)/gm, " ");
            // Escape double-quote with double-double-quote (see https://stackoverflow.com/questions/17808511/properly-escape-a-double-quote-in-csv)
            data = data.replace(/"/g, '""');
            // Push escaped string
            row.push('"' + data + '"');
        }
        csv.push(row.join(separator));
    }
    var csv_string = csv.join("\n");
    // Download it
    var filename =
        "export_" + table_id + "_" + new Date().toLocaleDateString() + ".csv";
    var link = document.createElement("a");
    link.style.display = "none";
    link.setAttribute("target", "_blank");
    link.setAttribute(
        "href",
        "data:text/csv;charset=utf-8," + encodeURIComponent(csv_string),
    );
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

export const Utils = {
    sum(arr) {
        return _.reduce(arr, (memo, num) => memo + num, 0);
    },
    avg(arr) {
        return Utils.sum(arr) / arr.length;
    },

    constantFeatureValue: _constantFeatureValue,

    getSetting,
    cacheFor,
    getAllCache,
    getCachedSetting: cacheFor(getSetting, 5 * 60 * 1000),

    ratingChangesLookbackMonths: 3,
    dateFormat: "YYYY-MM-DD",
    dateFormatYYYYMMDD: "YYYYMMDD",
    avgDaysInYear,
    avgDaysInQuarter,
    earningsTimeOfDayMap: {
        1: "After market close",
        2: "Before the open",
        3: "During market trading",
        4: "Unknown",
    },
    companyConfirmedQuery: {
        reportSourceFlag: 1,
    },
    monthsAgo(months) {
        return moment().subtract(months, "months").format(this.dateFormat);
    },
    getClosestPreviousWeekDayDateByCutoffTime: async function (
        OPTIONALrequestMomentDateTimeRightNowNyTime,
        format = Utils.dateFormat,
    ) {
        let requestMomentDateTimeRightNowNyTime =
            OPTIONALrequestMomentDateTimeRightNowNyTime ||
            moment().tz("America/New_York");

        var _alternativeDateTime = requestMomentDateTimeRightNowNyTime.format(
            "YYYY-MM-DD HH:mm:ss",
        );
        var _timeStr = _alternativeDateTime.substring(
            11,
            _alternativeDateTime.length,
        );

        let _beforeCutoffTime =
            _timeStr < (await Utils.getTradingDayCutoffTime());
        let _dayOfWeek = requestMomentDateTimeRightNowNyTime.day();

        var _dayDiffForEndDate = 0;

        if (_dayOfWeek === 1 && _beforeCutoffTime === true) {
            _dayDiffForEndDate = 3;
        } else if (_dayOfWeek === 0) {
            _dayDiffForEndDate = 2;
        } else if (_dayOfWeek === 6) {
            _dayDiffForEndDate = 1;
        } else if (
            _beforeCutoffTime === true &&
            [2, 3, 4, 5].indexOf(_dayOfWeek) > -1
        ) {
            _dayDiffForEndDate = 1;
        } else {
            _dayDiffForEndDate = 0;
        }

        let _avgRatingEndDate = requestMomentDateTimeRightNowNyTime
            .subtract(_dayDiffForEndDate, "days")
            .format(format);

        return _avgRatingEndDate;
    },
    getTradingDayCutoffTime: async function () {
        return await Utils.getCachedSetting(
            "clientSettings.ratingChanges.fourPmInEstTimeString",
        );
    },
    getHolidays: function () {
        return momentBiz.localeData()._holidays;
    },
    getMinMaxDate: function (datesOrPrices, field = "dateString") {
        const datesAsNums = (
            typeof datesOrPrices[0] === "string"
                ? datesOrPrices
                : _.pluck(datesOrPrices, field)
        ).map(this.convertToNumberDate);
        const min = Math.min(...datesAsNums);
        const max = Math.max(...datesAsNums);

        return {
            min: this.convertToStringDate(min),
            max: this.convertToStringDate(max),
        };
    },

    convertToNumberDate(YYYY_MM_DD) {
        return +YYYY_MM_DD.split("-").join("");
    },
    convertToStringDate(YYYYMMDD, delim = "-") {
        const dateStr = YYYYMMDD.toString();
        return [
            dateStr.substring(0, 4),
            dateStr.substring(4, 6),
            dateStr.substring(6, 8),
        ].join(delim);
    },
    addCalendarDays(YYYYMMDD, daysToAdd) {
        return +moment(YYYYMMDD.toString(), Utils.dateFormatYYYYMMDD)
            .add(daysToAdd, "days")
            .format(Utils.dateFormatYYYYMMDD);
    },
    dateRangeAround(referenceYYYYMMDD, spreadDays = 30) {
        return {
            $gte: Utils.addCalendarDays(referenceYYYYMMDD, -spreadDays),
            $lte: Utils.addCalendarDays(referenceYYYYMMDD, spreadDays),
        };
    },
    download_table_as_csv,
    memoizeWithTimeout,
    isBusinessDay,
    businessAdd,
    todaysDate() {
        return momentBiz().format(Utils.dateFormat);
    },

    ratingChanges: {
        async getRatingScalesForRatingChanges(ratingChanges) {
            const oldRatingIds = _.uniq(_.pluck(ratingChanges, "oldRatingId"));
            const newRatingIds = _.uniq(_.pluck(ratingChanges, "newRatingId"));
            const ratingScaleIds = _.union(oldRatingIds, newRatingIds);

            return await RatingScales.find(
                { _id: { $in: ratingScaleIds } },
                {
                    fields: {
                        _id: 1,
                        universalScaleValue: 1,
                        researchFirmId: 1,
                    },
                },
            ).fetchAsync();
        },
    },
    stockPrices: {
        getSimpleRollingPx: function (
            priceObjArray,
            endDate,
            rollingNum,
            isStrict = true,
        ) {
            const daysToSubtract =
                rollingNum - (Utils.isBusinessDay(endDate) ? 1 : 0);
            const startDate = Utils.businessAdd(endDate, -daysToSubtract);

            const prices = Utils.stockPrices.getPricesBetween(
                priceObjArray,
                startDate,
                endDate,
            );
            const closePrices = _.pluck(prices, "adjClose");

            if (!isStrict || rollingNum === closePrices.length) {
                return Utils.avg(closePrices);
            } else {
                console.log(
                    "there is an issue with rolling prices",
                    prices[0]?.symbol,
                    startDate,
                    endDate,
                    closePrices.length,
                    rollingNum,
                );
            }
        },

        getPricesBetween: function (priceObjArray, startDate, endDate) {
            var _filteredPricesArray = _.filter(
                priceObjArray,
                function (priceObjForDay) {
                    return (
                        priceObjForDay.dateString >= startDate &&
                        priceObjForDay.dateString <= endDate
                    );
                },
            );
            // TODO: ensure that all weekday prices exist starting at startDate ending at endDate (except holidays).
            var _sorted = _.sortBy(_filteredPricesArray, "dateString");

            return _sorted;
        },
        getPriceOnDayNoRetry(prices, dateString, priceField = "adjClose") {
            return Utils.stockPrices.getPricesBetween(
                prices,
                dateString,
                dateString,
            )[0]?.[priceField];
        },
        getPriceOnDay(prices, dateString, priceField = "adjClose") {
            const firstAttempt = Utils.stockPrices.getPriceOnDayNoRetry(
                prices,
                dateString,
                priceField,
            );
            if (_.isUndefined(firstAttempt)) {
                console.log("going back 1 day", dateString);
                const altDate = Utils.businessAdd(dateString, -1);
                return Utils.stockPrices.getPriceOnDayNoRetry(
                    prices,
                    altDate,
                    priceField,
                );
            }
            return firstAttempt;
        },
    },
};

momentBiz.updateLocale("us", {
    // https://www.nyse.com/markets/hours-calendars
    // https://www.sifma.org/resources/general/us-holiday-archive/
    holidays: [
        "2014-01-01",
        "2014-01-20",
        "2014-02-17",
        "2014-04-18",
        "2014-05-26",
        "2014-07-04",
        "2014-09-01",
        "2014-11-27",
        "2014-12-25",

        "2015-01-01",
        "2015-01-19",
        "2015-02-16",
        "2015-04-03",
        "2015-05-25",
        "2015-07-03",
        "2015-09-07",
        "2015-11-26",
        "2015-12-25",

        "2016-01-01",
        "2016-01-18",
        "2016-02-15",
        "2016-03-25",
        "2016-05-30",
        "2016-07-04",
        "2016-09-05",
        "2016-11-24",
        "2016-12-26",

        "2017-01-02",
        "2017-01-16",
        "2017-02-20",
        "2017-04-14",
        "2017-05-29",
        "2017-07-04",
        "2017-09-04",
        "2017-11-23",
        "2017-12-25",

        "2018-01-01",
        "2018-01-15",
        "2018-02-19",
        "2018-03-30",
        "2018-05-28",
        "2018-07-04",
        "2018-09-03",
        "2018-11-22",
        "2018-12-05",
        "2018-12-25",

        "2019-01-01",
        "2019-01-21",
        "2019-02-18",
        "2019-04-19",
        "2019-05-27",
        "2019-07-04",
        "2019-09-02",
        "2019-11-28",
        "2019-12-25",

        "2020-01-01",
        "2020-01-20",
        "2020-02-17",
        "2020-04-10",
        "2020-05-25",
        "2020-07-03",
        "2020-09-07",
        "2020-11-26",
        "2020-12-25",

        "2021-01-01",
        "2021-01-18",
        "2021-02-15",
        "2021-04-02",
        "2021-05-31",
        "2021-06-18",
        "2021-07-05",
        "2021-09-06",
        "2021-11-25",
        "2021-12-24",

        "2022-01-17",
        "2022-02-21",
        "2022-04-15",
        "2022-05-30",
        "2022-06-20",
        "2022-07-04",
        "2022-09-05",
        "2022-11-24",
        "2022-12-26",

        "2023-01-02",
        "2023-01-16",
        "2023-02-20",
        "2023-04-07",
        "2023-05-29",
        "2023-06-19",
        "2023-07-04",
        "2023-09-04",
        "2023-11-23",
        "2023-12-25",

        "2024-01-01",
        "2024-01-15",
        "2024-02-19",
        "2024-03-29",
        "2024-05-27",
        "2024-06-19",
        "2024-07-04",
        "2024-09-02",
        "2024-11-28",
        "2024-12-25",

        "2025-01-01",
        "2025-01-09",
        "2025-01-20",
        "2025-02-17",
        "2025-04-18",
        "2025-05-26",
        "2025-06-19",
        "2025-07-04",
        "2025-09-01",
        "2025-11-27",
        "2025-12-25",

        "2026-01-01",
        "2026-01-19",
        "2026-02-16",
        "2026-04-03",
        "2026-05-25",
        "2026-06-19",
        "2026-07-03",
        "2026-09-07",
        "2026-11-26",
        "2026-12-25",

        "2027-01-01",
        "2027-01-18",
        "2027-02-15",
        "2027-03-26",
        "2027-05-31",
        "2027-06-18",
        "2027-07-05",
        "2027-09-06",
        "2027-11-25",
        "2027-12-24",
        "2027-12-31",
        "2028-01-17",
        "2028-02-21",
        "2028-04-14",
        "2028-05-29",
        "2028-06-19",
        "2028-07-04",
        "2028-09-04",
        "2028-11-23",
        "2028-12-25",
        "2029-01-01",
        "2029-01-15",
        "2029-02-19",
        "2029-03-30",
        "2029-05-28",
        "2029-06-19",
        "2029-07-04",
        "2029-09-03",
        "2029-11-22",
        "2029-12-25",
        "2030-01-01",
        "2030-01-21",
        "2030-02-18",
        "2030-04-19",
        "2030-05-27",
        "2030-06-19",
        "2030-07-04",
        "2030-09-02",
        "2030-11-28",
        "2030-12-25",
        "2031-01-01",
        "2031-01-20",
        "2031-02-17",
        "2031-04-11",
        "2031-05-26",
        "2031-06-19",
        "2031-07-04",
        "2031-09-01",
        "2031-11-27",
        "2031-12-25",
        "2032-01-01",
        "2032-01-19",
        "2032-02-16",
        "2032-03-26",
        "2032-05-31",
        "2032-06-18",
        "2032-07-05",
        "2032-09-06",
        "2032-11-25",
        "2032-12-24",
        "2032-12-31",
        "2033-01-17",
        "2033-02-21",
        "2033-04-15",
        "2033-05-30",
        "2033-06-20",
        "2033-07-04",
        "2033-09-05",
        "2033-11-24",
        "2033-12-26",
        "2034-01-02",
        "2034-01-16",
        "2034-02-20",
        "2034-04-07",
        "2034-05-29",
        "2034-06-19",
        "2034-07-04",
        "2034-09-04",
        "2034-11-23",
        "2034-12-25",
        "2035-01-01",
        "2035-01-15",
        "2035-02-19",
        "2035-03-23",
        "2035-05-28",
        "2035-06-19",
        "2035-07-04",
        "2035-09-03",
        "2035-11-22",
        "2035-12-25",
        "2036-01-01",
        "2036-01-21",
        "2036-02-18",
        "2036-04-11",
        "2036-05-26",
        "2036-06-19",
        "2036-07-04",
        "2036-09-01",
        "2036-11-27",
        "2036-12-25",
        "2037-01-01",
        "2037-01-19",
        "2037-02-16",
        "2037-04-03",
        "2037-05-25",
        "2037-06-19",
        "2037-07-03",
        "2037-09-07",
        "2037-11-26",
        "2037-12-25",
        "2038-01-01",
        "2038-01-18",
        "2038-02-15",
        "2038-04-23",
        "2038-05-31",
        "2038-06-18",
        "2038-07-05",
        "2038-09-06",
        "2038-11-25",
        "2038-12-24",
        "2038-12-31",
        "2039-01-17",
        "2039-02-21",
        "2039-04-08",
        "2039-05-30",
        "2039-06-20",
        "2039-07-04",
        "2039-09-05",
        "2039-11-24",
        "2039-12-26",
        "2040-01-02",
        "2040-01-16",
        "2040-02-20",
        "2040-03-30",
        "2040-05-28",
        "2040-06-19",
        "2040-07-04",
        "2040-09-03",
        "2040-11-22",
        "2040-12-25",
    ],
    holidayFormat: Utils.dateFormat,
});
