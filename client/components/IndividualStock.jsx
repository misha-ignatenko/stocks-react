import React, { useState } from "react";
import { useTracker } from "meteor/react-meteor-data";
import { Meteor } from "meteor/meteor";

import FirmRatingAccuracy from "./Ratings/FirmRatingAccuracy.jsx";

function IndividualStock() {
    const [selectedStock, setSelectedStock] = useState(null);
    const [searchValue, setSearchValue] = useState("");

    const userId = useTracker(() => Meteor.userId(), []);

    const searchingStock = (e) => {
        setSearchValue(e.target.value.toUpperCase());
    };

    const clearSelectedStock = () => {
        setSelectedStock(null);
        setSearchValue("");
    };

    const selectFirstSearchResult = async (event) => {
        if (event.keyCode === 13) {
            const symbol = searchValue;
            try {
                const res = await Meteor.callAsync("insertNewStockSymbols", [
                    symbol,
                ]);
                if (res[symbol]) {
                    setSelectedStock(symbol);
                } else {
                    console.log("the symbol is invalid: ", symbol);
                    clearSelectedStock();
                }
            } catch (err) {
                console.error("Error inserting stock symbol:", err);
                clearSelectedStock();
            }
        }
    };

    if (!userId) {
        return (
            <div className="container">
                You must be logged in to view this page.
            </div>
        );
    }

    return (
        <div className="container">
            <br />
            <br />
            search for:
            <input
                className="individualStockSearch"
                value={searchValue}
                onChange={searchingStock}
                onKeyDown={selectFirstSearchResult}
                placeholder="Enter stock symbol"
            />
            <br />
            {selectedStock && (
                <div>
                    selected stock: {selectedStock}
                    <button onClick={clearSelectedStock}>Clear</button>
                </div>
            )}
            {selectedStock && (
                <div className="container">
                    <FirmRatingAccuracy symbol={selectedStock} />
                </div>
            )}
        </div>
    );
}

export default IndividualStock;
