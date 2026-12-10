import { Meteor } from "meteor/meteor";
import _ from "underscore";
import moment from "moment-timezone";
const momentBiz = require("moment-business-days");
import { Settings, RatingScales } from "../lib/collections";
import { IgnRegression } from "./ign-regr";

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
    getMinMaxFromArrOfObj: function (arrOfObj, key) {
        var _max = -1000000000.0;
        var _min = 1000000000.0;
        if (arrOfObj && arrOfObj.length > 0) {
            arrOfObj.forEach(function (obj) {
                var _val = parseFloat(obj[key]);
                if (_val > _max) {
                    _max = _val;
                }
                if (_val < _min) {
                    _min = _val;
                }
            });

            return [_min, _max];
        } else {
            return [];
        }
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

    getCachedRatingScale: cacheFor(
        async (id) => {
            return await RatingScales.findOneAsync(id);
        },
        24 * 60 * 60 * 1000, // 24 hours
    ),
    ratingChanges: {
        generateAverageAnalystRatingTimeSeries: async function (
            symbol,
            startDate,
            endDate,
            _allRatingChangesForSymbol,
        ) {
            let _ratingChangesOfInterest = _.sortBy(
                _allRatingChangesForSymbol.filter((r) => {
                    const d = r.dateString;
                    return d >= startDate && d <= endDate;
                }),
                "dateString",
            );

            _ratingChangesOfInterest =
                await Utils.ratingChanges.excludeRatingChangesWhoseFirmsInitiatedOrSuspendedOrDroppedCoverage(
                    _ratingChangesOfInterest,
                );
            console.log(
                "generateAverageAnalystRatingTimeSeries",
                symbol,
                startDate,
                endDate,
                _allRatingChangesForSymbol.length,
                _ratingChangesOfInterest.length,
            );

            //_ratingChangesOfInterest is already sorted with dates in increasing order

            //determine the number of unique research firms
            var _uniqueFirms = _.uniq(
                _.pluck(_ratingChangesOfInterest, "researchFirmId"),
            );

            var _result = [];

            var _zeroSeries = [];
            _uniqueFirms.forEach(function (uniqueFirmId) {
                var i = 0;
                while (i < _ratingChangesOfInterest.length) {
                    if (
                        _ratingChangesOfInterest[i].researchFirmId ===
                        uniqueFirmId
                    ) {
                        _zeroSeries.push(
                            _ratingChangesOfInterest[i].oldRatingId,
                        );
                        break;
                    }
                    i++;
                }
            });

            //_result.push({
            //    date: new Date(startDate).toUTCString(),
            //    ratingScalesIds: _zeroSeries
            //});

            // console.log("all rating changes of interest: ", _ratingChangesOfInterest);
            var _uniqDates = [new Date(startDate).toUTCString()];
            _uniqDates = _uniqDates.concat(
                _.pluck(_ratingChangesOfInterest, "date"),
            );

            //figure out date for finalSeries
            var _dateForFinalSeries;
            var _today = moment(new Date()).format(Utils.dateFormat);
            if (moment(_today).isBefore(endDate)) {
                _dateForFinalSeries = new Date().toUTCString();
            } else {
                _dateForFinalSeries = new Date(endDate).toUTCString();
            }
            _uniqDates.push(_dateForFinalSeries);
            // one entry per calendar day: several rating changes on the same day
            // must not become separate entries (each entry used to take up a trading day)
            _uniqDates = _.uniq(_uniqDates, false, function (d) {
                return new Date(d).toISOString().substring(0, 10);
            });
            // console.log("unique dates: ", _uniqDates);

            _uniqDates.forEach(function (uniqDate) {
                var __arrayOfConnectedRatingChanges = [];
                _uniqueFirms.forEach(function (firmId) {
                    var _id = Utils.ratingChanges.getLatestRatingScaleIdFor(
                        _allRatingChangesForSymbol,
                        symbol,
                        firmId,
                        uniqDate,
                    );
                    __arrayOfConnectedRatingChanges.push(_id);
                });

                _result.push({
                    date: uniqDate,
                    ratingScalesIds: __arrayOfConnectedRatingChanges,
                });
            });
            // console.log("RESULT from avg ratings: ", _result);

            var _final = [];
            for (const res of _result) {
                var _sum = 0;
                var _divisor = res.ratingScalesIds.length;
                var _ratingScalesArr = [];
                for (const ratingScaleId of res.ratingScalesIds) {
                    var _rSc = await Utils.getCachedRatingScale(ratingScaleId);
                    if (
                        _rSc.universalScaleValue ===
                            "beforeCoverageInitiatedString" ||
                        _rSc.universalScaleValue === "coverageDroppedString" ||
                        _rSc.universalScaleValue ===
                            "coverageTemporarilySuspendedString"
                    ) {
                        _divisor -= 1;
                    } else {
                        _sum += _rSc.universalScaleValue;
                    }

                    _ratingScalesArr.push({
                        _id: ratingScaleId,
                        researchFirmId: _rSc.researchFirmId,
                        universalScaleValue: _rSc.universalScaleValue,
                    });
                }
                //TODO omit ratingScalesIds -- extra info
                _final.push(
                    _.extend(res, {
                        avg: parseFloat(_sum / _divisor),
                        ratingScales: _ratingScalesArr,
                    }),
                );
            }

            return _final;
        },

        excludeRatingChangesWhoseFirmsInitiatedOrSuspendedOrDroppedCoverage:
            async function (ratingsChangesArray) {
                var _firmIdsWhoseRatingsToReject = [];

                for (const rChange of ratingsChangesArray) {
                    var _newRScale = await Utils.getCachedRatingScale(
                        rChange.newRatingId,
                    );
                    var _oldRScale = await Utils.getCachedRatingScale(
                        rChange.oldRatingId,
                    );
                    var _newRScaleValue = _newRScale.universalScaleValue;
                    var _oldRScaleValue = _oldRScale.universalScaleValue;
                    if (
                        _newRScaleValue === "beforeCoverageInitiatedString" ||
                        _newRScaleValue === "coverageDroppedString" ||
                        _newRScaleValue ===
                            "coverageTemporarilySuspendedString" ||
                        _oldRScaleValue === "beforeCoverageInitiatedString" ||
                        _oldRScaleValue === "coverageDroppedString" ||
                        _oldRScaleValue === "coverageTemporarilySuspendedString"
                    ) {
                        _firmIdsWhoseRatingsToReject.push(
                            _newRScale.researchFirmId,
                        );
                        _firmIdsWhoseRatingsToReject.push(
                            _oldRScale.researchFirmId,
                        );
                    }
                }
                _firmIdsWhoseRatingsToReject = _.uniq(
                    _firmIdsWhoseRatingsToReject,
                );

                if (_firmIdsWhoseRatingsToReject.length > 0) {
                    ratingsChangesArray = _.reject(
                        ratingsChangesArray,
                        function (ratingsChange) {
                            return (
                                _firmIdsWhoseRatingsToReject.indexOf(
                                    ratingsChange.researchFirmId,
                                ) > -1
                            );
                        },
                    );
                }

                return ratingsChangesArray;
            },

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

        getLatestRatingScaleIdFor: function (
            allRatingChanges,
            symbol,
            researchFirmId,
            requestedDate,
        ) {
            var _ratingChanges = _.filter(allRatingChanges, function (rCh) {
                return (
                    rCh.researchFirmId === researchFirmId &&
                    rCh.symbol === symbol
                );
            });
            var rDate = moment(new Date(requestedDate)).format(
                Utils.dateFormat,
            );

            var _ratingScaleId;
            if (_ratingChanges && _ratingChanges.length > 0) {
                var _onOrBeforeUnsorted = _.filter(
                    _ratingChanges,
                    function (rChange) {
                        var _extractedDateStringNoTimezone = moment(
                            new Date(rChange.date),
                        ).format(Utils.dateFormat);
                        return (
                            moment(_extractedDateStringNoTimezone).isSame(
                                rDate,
                            ) ||
                            moment(_extractedDateStringNoTimezone).isBefore(
                                rDate,
                            )
                        );
                    },
                );
                var _afterUnsorted = _.filter(
                    _ratingChanges,
                    function (rChange) {
                        var _extractedDateStringNoTimezone = moment(
                            new Date(rChange.date),
                        ).format(Utils.dateFormat);
                        return moment(_extractedDateStringNoTimezone).isAfter(
                            rDate,
                        );
                    },
                );
                var _onOrBeforeSorted = _.sortBy(
                    _onOrBeforeUnsorted,
                    function (obj) {
                        return moment(new Date(obj.date));
                    },
                );
                var _afterSorted = _.sortBy(_afterUnsorted, function (obj) {
                    return moment(new Date(obj.date));
                });

                if (_onOrBeforeSorted && _onOrBeforeSorted.length > 0) {
                    //case 1
                    //check if anything is for date or before
                    //if yes, grab the newRatingId of the last item in that array
                    _ratingScaleId =
                        _onOrBeforeSorted[_onOrBeforeSorted.length - 1]
                            .newRatingId;
                } else if (_afterSorted && _afterSorted.length > 0) {
                    //case 2
                    //if there's something that's after the requested date, then
                    // return oldRatingId of the rating change that's closest to requested date (index 0)
                    _ratingScaleId = _afterSorted[0].oldRatingId;
                }
            }

            return _ratingScaleId;
        },

        generateAverageAnalystRatingTimeSeriesEveryDay: function (
            _averageAnalystRatingSeries,
            historicalData,
        ) {
            var _result = [];
            //_result that we return should have the same length as historicalData
            if (_averageAnalystRatingSeries.length > 1) {
                var _seriesDates = _averageAnalystRatingSeries.map(
                    function (entry) {
                        return new Date(entry.date)
                            .toISOString()
                            .substring(0, 10);
                    },
                );
                var _seriesIndex = 0;
                historicalData.forEach(function (histData) {
                    var _date =
                        histData.dateString ||
                        moment(histData.date)
                            .tz("America/New_York")
                            .format(Utils.dateFormat);
                    // use the latest entry dated on or before this trading day,
                    // skipping every entry that has already taken effect
                    while (
                        _seriesIndex + 1 < _seriesDates.length &&
                        _seriesDates[_seriesIndex + 1] <= _date
                    ) {
                        _seriesIndex++;
                    }
                    _result.push(
                        _.extend(
                            _.omit(
                                _averageAnalystRatingSeries[_seriesIndex],
                                "date",
                            ),
                            {
                                date: histData.date,
                                dateString: histData.dateString,
                            },
                        ),
                    );
                });
            }
            console.log("the length of average: ", _result.length);

            return _result;
        },

        generateWeightedAnalystRatingsTimeSeriesEveryDay: function (
            _avgRatingsSeriesEveryDay,
            _startDateForRegression,
            _endDateForRegression,
            historicalData,
            priceReactionDelayDays,
            priceType,
            _pctGoDownPerDayAtMinRating,
            _pctGoUpPerDayAtMaxRating,
            _stepSize,
            _maxIter,
        ) {
            var _result = {};

            //prepare data and run regression
            var _data =
                Utils.ratingChanges.prepareDataForMultipleRegressionGradientDescentByResearchFirm(
                    _avgRatingsSeriesEveryDay,
                    historicalData,
                    _startDateForRegression,
                    _endDateForRegression,
                    priceReactionDelayDays,
                    priceType,
                );

            var _featureMatrix = _data.featureMatrix;
            var _actualOutput = _data.actualOutput;
            var _initialWeights = JSON.stringify(_data.initialWeights);
            if (
                !_featureMatrix ||
                _featureMatrix.length < 2 ||
                _featureMatrix.length !== _actualOutput.length
            ) {
                console.log(
                    "not enough aligned ratings and prices for the regression",
                    _featureMatrix && _featureMatrix.length,
                    _actualOutput && _actualOutput.length,
                );
            } else {
                var _maxRatingValue = 120;
                var _minRatingValue = 0;
                //the cutoff value is the value at which we consider rating to be positive or negative
                var _cutoffValue = (_maxRatingValue - _minRatingValue) / 2;
                var _resultFromGradientDescent2;
                try {
                    _resultFromGradientDescent2 =
                        IgnRegression.functions.ratings_path_gradient_descent(
                            _featureMatrix,
                            _actualOutput,
                            JSON.parse(_initialWeights),
                            {
                                goDownPerDayAtMinRating:
                                    _pctGoDownPerDayAtMinRating / 100,
                                goUpPerDayAtMaxRating:
                                    _pctGoUpPerDayAtMaxRating / 100,
                                minRatingValue: _minRatingValue,
                                maxRatingValue: _maxRatingValue,
                                cutoffValue: _cutoffValue,
                                stepSize: _stepSize,
                                maxIter: _maxIter,
                            },
                        );
                } catch (e) {
                    // leave the weighted series empty; the average series still works
                    console.log(
                        "weighted ratings regression failed:",
                        e.message,
                    );
                    return _result;
                }
                console.log(
                    "rms log error: ",
                    _resultFromGradientDescent2.rmsLogError,
                    "converged: ",
                    _resultFromGradientDescent2.converged,
                );
                var _firmsAndWeights = {};
                _.each(_data.uniqueResearchFirmIds, function (firmId, idx) {
                    _firmsAndWeights[firmId] =
                        _resultFromGradientDescent2.weights[idx];
                });
                console.log("firms and weights: ", _firmsAndWeights);
                console.log(
                    "total iterations: ",
                    _resultFromGradientDescent2.iter,
                );

                var _preparedArrayOfWeightedRatings =
                    Utils.ratingChanges.prepareArrayOfWeightedRatingsForGraph(
                        _data.uniqueResearchFirmIds,
                        _resultFromGradientDescent2.weights,
                        _avgRatingsSeriesEveryDay,
                    );
                _result = {
                    ratings: _preparedArrayOfWeightedRatings,
                    weights: _firmsAndWeights,
                };
            }

            return _result;
        },

        prepareDataForMultipleRegressionGradientDescentByResearchFirm:
            function (
                avgRatingsDataRaw,
                pricesDataRaw,
                startDateForRegr,
                endDateForRegr,
                priceReactionDelayDays,
                priceType,
            ) {
                var _result = {};

                //reject those avgRatings that do not fall within the specified training set date range
                var _avgRatingsDataWithinDateRange = [];
                avgRatingsDataRaw.forEach(function (avgRawData) {
                    var _thisDate = new Date(avgRawData.date)
                        .toISOString()
                        .substring(0, 10);
                    if (
                        !moment(_thisDate).isAfter(endDateForRegr) &&
                        !moment(_thisDate).isBefore(startDateForRegr)
                    ) {
                        _avgRatingsDataWithinDateRange.push(avgRawData);
                    }
                });
                var avgRatingsData = _avgRatingsDataWithinDateRange.slice(
                    0,
                    _avgRatingsDataWithinDateRange.length -
                        priceReactionDelayDays,
                );

                var _pricesDataWithinDateRange = [];
                pricesDataRaw.forEach(function (priceItem) {
                    var _thisDate = new Date(priceItem.date)
                        .toISOString()
                        .substring(0, 10);
                    if (
                        !moment(_thisDate).isAfter(endDateForRegr) &&
                        !moment(_thisDate).isBefore(startDateForRegr)
                    ) {
                        _pricesDataWithinDateRange.push(priceItem);
                    }
                });
                var pricesData = _pricesDataWithinDateRange.slice(
                    priceReactionDelayDays,
                    _pricesDataWithinDateRange.length,
                );

                var _uniqueResearchFirmIds = [];
                avgRatingsData.forEach(function (obj) {
                    if (obj.ratingScales) {
                        obj.ratingScales.forEach(function (ratingScaleInfo) {
                            if (
                                ratingScaleInfo.researchFirmId &&
                                _.indexOf(
                                    _uniqueResearchFirmIds,
                                    ratingScaleInfo.researchFirmId,
                                ) === -1
                            ) {
                                _uniqueResearchFirmIds.push(
                                    ratingScaleInfo.researchFirmId,
                                );
                            }
                        });
                    }
                });

                //generate feature matrix
                var _featureMatrix = [];
                avgRatingsData.forEach(function (obj) {
                    var _features = new Array(_uniqueResearchFirmIds.length);
                    if (obj.ratingScales) {
                        obj.ratingScales.forEach(function (ratingScaleInfo) {
                            if (
                                ratingScaleInfo.universalScaleValue &&
                                ratingScaleInfo.researchFirmId
                            ) {
                                _features[
                                    _.indexOf(
                                        _uniqueResearchFirmIds,
                                        ratingScaleInfo.researchFirmId,
                                    )
                                ] = ratingScaleInfo.universalScaleValue;
                            }
                        });
                    }

                    //todo set those undefined inside feature to zeros

                    _features.unshift(_constantFeatureValue);
                    _featureMatrix.push(_features);
                });
                _result.featureMatrix = _featureMatrix;

                var _initialWeights = [];
                _uniqueResearchFirmIds.forEach(function (firmId) {
                    _initialWeights.push(1 / _uniqueResearchFirmIds.length);
                });
                var _initialWeightForConstant =
                    1 / _uniqueResearchFirmIds.length;
                _initialWeights.unshift(_initialWeightForConstant);
                _result.initialWeights = _initialWeights;

                var _actualOutput = [];
                pricesData.forEach(function (pricePt) {
                    _actualOutput.push(pricePt[priceType]);
                });
                _result.actualOutput = _actualOutput;

                _uniqueResearchFirmIds.unshift("constant");
                _result.uniqueResearchFirmIds = _uniqueResearchFirmIds;

                return _result;
            },

        prepareArrayOfWeightedRatingsForGraph: function (
            uniqueResearchFirmIds,
            ratingFirmsWeights,
            avgRatingsEveryDay,
        ) {
            var _result = [];

            avgRatingsEveryDay.forEach(function (obj) {
                var _totaleightedRating = 0;
                obj.ratingScales.forEach(function (ratingScale) {
                    var _firmIndex = _.indexOf(
                        uniqueResearchFirmIds,
                        ratingScale.researchFirmId,
                    );
                    var _firmWeight = ratingFirmsWeights[_firmIndex];
                    _totaleightedRating +=
                        _firmWeight * ratingScale.universalScaleValue;
                });
                //also add the constant
                var _constantIndex = _.indexOf(
                    uniqueResearchFirmIds,
                    "constant",
                );
                var _constantWeight = ratingFirmsWeights[_constantIndex];
                _totaleightedRating += _constantWeight * _constantFeatureValue;

                var _toPush = _.omit(obj, "avg");
                _toPush = _.extend(_toPush, {
                    weightedRating: _totaleightedRating,
                });
                _result.push(_toPush);

                //_result.push(_.extend(obj, {
                //    weightedRating: _totaleightedRating
                //}));
            });

            return _result;
        },

        predictionsBasedOnRatings: function (
            _datesAndRatings,
            pricesArr,
            priceTypeStr,
            rollingPx,
            _minRatingValue,
            _maxRatingValue,
            _cutoffValue,
            pctDownPerDay,
            pctUpPerDay,
        ) {
            var _result = [];

            var datesAndRatingsObj = {};
            _.each(_datesAndRatings, function (obj) {
                datesAndRatingsObj[obj.dateString] = obj.rating;
            });

            // generate result. initial price is price at the beginning of the series
            _result.push({
                dateString: pricesArr[0].dateString,
                price: rollingPx || pricesArr[0][priceTypeStr],
                date: pricesArr[0].date,
            });
            _.each(pricesArr, function (obj, index) {
                if (index > 0) {
                    var _previousPrice = _result[index - 1].price;
                    var _rating = datesAndRatingsObj[obj.dateString];
                    var _dayIncrease;
                    var _fractionOfMaxGoUp;
                    var _fractionOfMaxGoDown;
                    var goUpPerDayAtMaxRating = pctUpPerDay / 100;
                    var goDownPerDayAtMinRating = pctDownPerDay / 100;
                    if (_rating >= _cutoffValue) {
                        _fractionOfMaxGoUp =
                            (_rating - _cutoffValue) /
                            (_maxRatingValue - _cutoffValue);
                        _dayIncrease =
                            _fractionOfMaxGoUp * goUpPerDayAtMaxRating;
                    } else {
                        _fractionOfMaxGoDown =
                            (_cutoffValue - _rating) /
                            (_cutoffValue - _minRatingValue);
                        _dayIncrease =
                            -_fractionOfMaxGoDown * goDownPerDayAtMinRating;
                    }
                    var _predictedPrice = _previousPrice * (1 + _dayIncrease);

                    _result.push({
                        dateString: obj.dateString,
                        date: obj.date,
                        price: _predictedPrice,
                    });
                }
            });

            return _result;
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
