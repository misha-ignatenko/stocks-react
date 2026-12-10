import React, { useState, useEffect, useMemo } from "react";
import { Meteor } from "meteor/meteor";
import Highcharts from "highcharts/highstock";
import HighchartsReact from "highcharts-react-official";

// firms drawn on the graph by default; the rest can be turned on from the legend
const FIRMS_SHOWN_ON_GRAPH = 5;

const fmt = (value, digits = 1) =>
    value === null || value === undefined ? "–" : value.toFixed(digits);
const toTime = (dateString) => Date.parse(dateString);

function CallsTable({ calls }) {
    return (
        <table className="table table-sm">
            <thead>
                <tr>
                    <th>from</th>
                    <th>to</th>
                    <th>rating</th>
                    <th>trading days</th>
                    <th>stock vs benchmark (%)</th>
                    <th>right?</th>
                </tr>
            </thead>
            <tbody>
                {calls.map((call) => (
                    <tr key={call.startDate}>
                        <td>{call.startDate}</td>
                        <td>
                            {call.endDate}
                            {call.open ? " (current)" : ""}
                        </td>
                        <td>{call.rating}</td>
                        <td>{call.tradingDays}</td>
                        <td>{fmt(call.stockExcessPct)}</td>
                        <td>
                            {call.correct === null
                                ? "no direction"
                                : call.correct
                                  ? "yes"
                                  : "no"}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function FirmRatingAccuracy({ symbol }) {
    const [data, setData] = useState(undefined);
    const [error, setError] = useState(undefined);
    const [expandedFirmId, setExpandedFirmId] = useState(null);
    const [shownFirmIds, setShownFirmIds] = useState(new Set());

    useEffect(() => {
        if (!symbol) return;
        let cancelled = false;
        setData(undefined);
        setError(undefined);
        setExpandedFirmId(null);
        Meteor.callAsync("getFirmRatingAccuracy", symbol)
            .then((res) => {
                if (cancelled) return;
                setData(res);
                setShownFirmIds(
                    new Set(
                        res.firms
                            .filter((firm) => !firm.lowEvidence)
                            .slice(0, FIRMS_SHOWN_ON_GRAPH)
                            .map((firm) => firm.researchFirmId),
                    ),
                );
            })
            .catch((err) => !cancelled && setError(err.reason || err.message));
        return () => {
            cancelled = true;
        };
    }, [symbol]);

    const toggleFirmOnGraph = (firmId) => {
        setShownFirmIds((prev) => {
            const next = new Set(prev);
            if (next.has(firmId)) {
                next.delete(firmId);
            } else {
                next.add(firmId);
            }
            return next;
        });
    };

    // a fixed color per firm (by table position), so toggling doesn't recolor lines
    const colorFor = (firmIndex) => {
        const colors = Highcharts.getOptions().colors;
        return colors[(firmIndex + 1) % colors.length];
    };

    const chartOptions = useMemo(() => {
        if (!data) return null;
        return {
            chart: { height: 650 },
            rangeSelector: { selected: 5 },
            navigator: { height: 30 },
            legend: { enabled: true },
            tooltip: { split: false, shared: true },
            yAxis: [
                {
                    title: { text: "price" },
                    opposite: false,
                    top: "0%",
                    height: "55%",
                    labels: { align: "right", x: -6 },
                },
                {
                    title: { text: "rating" },
                    opposite: false,
                    top: "60%",
                    height: "40%",
                    offset: 0,
                    min: 0,
                    max: 120,
                    tickPositions: [0, 30, 60, 90, 120],
                    labels: { align: "right", x: -6 },
                    plotLines: [
                        {
                            value: 60,
                            width: 1,
                            color: "#999",
                            dashStyle: "Dash",
                        },
                    ],
                },
            ],
            series: [
                {
                    name: symbol,
                    color: colorFor(-1),
                    data: data.prices.map(([d, p]) => [toTime(d), p]),
                    tooltip: { valueDecimals: 2 },
                },
                ...data.firms
                    .map((firm, i) => ({ firm, i }))
                    .filter(({ firm }) => shownFirmIds.has(firm.researchFirmId))
                    .map(({ firm, i }) => ({
                        name: firm.name,
                        color: colorFor(i),
                        yAxis: 1,
                        step: "left",
                        data: firm.series.map(([d, r]) => [toTime(d), r]),
                    })),
            ],
        };
    }, [data, symbol, shownFirmIds]);

    if (error) {
        return <div>Firm rating accuracy: {error}</div>;
    }
    if (!data) {
        return <div>Loading firm rating accuracy for {symbol}...</div>;
    }

    const versus = data.benchmarkSymbol
        ? `vs ${data.benchmarkSymbol}`
        : "(raw, no benchmark prices)";

    return (
        <div>
            <h4>Which firms were right about {symbol}?</h4>
            <p>
                From <b>{data.startDate}</b> to <b>{data.endDate}</b>, {symbol}{" "}
                returned <b>{fmt(data.stockExcessPct)}%</b> {versus}. A call is
                a stretch where a firm held one rating: above neutral (60) it is
                right if {symbol} beat the benchmark, below neutral if it
                lagged. The follow return is what you would have earned {versus}{" "}
                by going long in proportion to how bullish the firm was (short
                when bearish). Firms with fewer than 3 directional calls or less
                than a year of coverage are greyed out. Tick firms in the table
                to draw them on the graph.
            </p>
            <HighchartsReact
                highcharts={Highcharts}
                constructorType="stockChart"
                options={chartOptions}
                oneToOne={true}
            />
            <table className="table table-sm">
                <thead>
                    <tr>
                        <th>graph</th>
                        <th>firm</th>
                        <th>current rating</th>
                        <th>calls</th>
                        <th>right / directional</th>
                        <th>hit rate (%)</th>
                        <th>days covered</th>
                        <th>follow return, annualized (%)</th>
                    </tr>
                </thead>
                <tbody>
                    {data.firms.map((firm, i) => {
                        const expanded = expandedFirmId === firm.researchFirmId;
                        const shown = shownFirmIds.has(firm.researchFirmId);
                        return (
                            <React.Fragment key={firm.researchFirmId}>
                                <tr
                                    style={{
                                        cursor: "pointer",
                                        color: firm.lowEvidence
                                            ? "#999"
                                            : undefined,
                                    }}
                                    onClick={() =>
                                        setExpandedFirmId(
                                            expanded
                                                ? null
                                                : firm.researchFirmId,
                                        )
                                    }
                                >
                                    <td onClick={(e) => e.stopPropagation()}>
                                        <input
                                            type="checkbox"
                                            checked={shown}
                                            onChange={() =>
                                                toggleFirmOnGraph(
                                                    firm.researchFirmId,
                                                )
                                            }
                                        />{" "}
                                        <span
                                            style={{
                                                color: shown
                                                    ? colorFor(i)
                                                    : "transparent",
                                            }}
                                        >
                                            ▬
                                        </span>
                                    </td>
                                    <td>
                                        {expanded ? "▾ " : "▸ "}
                                        {firm.name}
                                    </td>
                                    <td>
                                        {firm.currentRating ?? "not covering"}
                                    </td>
                                    <td>{firm.callCount}</td>
                                    <td>
                                        {firm.correctCalls} /{" "}
                                        {firm.directionalCalls}
                                    </td>
                                    <td>{fmt(firm.hitRatePct, 0)}</td>
                                    <td>{firm.daysCovered}</td>
                                    <td>
                                        <b>{fmt(firm.annualizedFollowPct)}</b>
                                    </td>
                                </tr>
                                {expanded && (
                                    <tr>
                                        <td colSpan={8}>
                                            <CallsTable calls={firm.calls} />
                                        </td>
                                    </tr>
                                )}
                            </React.Fragment>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

export default FirmRatingAccuracy;
