// Fits research-firm weights to a stock's price history.
//
// Model: the weighted rating on day t is r_t = w . x_t, and the predicted price
// moves from the previous day by g(r_t), a percentage that is linear on each
// side of cutoffValue (goUpPerDayAtMaxRating at maxRatingValue,
// -goDownPerDayAtMinRating at minRatingValue):
//     P_0 = y_0,   P_t = P_{t-1} * (1 + g(r_t))
// Weights are kept on the simplex (w >= 0, sum w = 1), so r_t stays a weighted
// average of the ratings. The loss is the mean squared log-price error, so the
// result does not depend on the stock's price level.

// Euclidean projection onto { w >= 0, sum w = 1 } (Duchi et al. 2008).
function projectToSimplex(v) {
    const sorted = [...v].sort((a, b) => b - a);
    let cumulativeSum = 0;
    let theta = 0;
    sorted.forEach((value, i) => {
        cumulativeSum += value;
        const t = (cumulativeSum - 1) / (i + 1);
        if (value - t > 0) {
            theta = t;
        }
    });
    return v.map((value) => Math.max(0, value - theta));
}

function ratings_path_gradient_descent(
    featureMatrix,
    actualOutput,
    initialWeights,
    {
        goDownPerDayAtMinRating,
        goUpPerDayAtMaxRating,
        minRatingValue,
        maxRatingValue,
        cutoffValue,
        stepSize = 1,
        tolerance = 1e-8,
        maxIter = 1000,
    },
) {
    const numDays = featureMatrix.length;
    const numFeatures = initialWeights.length;
    if (numDays < 2 || actualOutput.length !== numDays) {
        throw new Error(
            "featureMatrix and actualOutput must have the same length (at least 2)",
        );
    }
    featureMatrix.forEach((row, t) => {
        if (
            row.length !== numFeatures ||
            row.some(
                (x) =>
                    !Number.isFinite(x) ||
                    x < minRatingValue ||
                    x > maxRatingValue,
            )
        ) {
            throw new Error(
                `featureMatrix row ${t} must have ${numFeatures} ratings within [${minRatingValue}, ${maxRatingValue}]`,
            );
        }
    });
    if (actualOutput.some((price) => !(price > 0))) {
        throw new Error("actualOutput prices must be positive");
    }

    const slopeUp = goUpPerDayAtMaxRating / (maxRatingValue - cutoffValue);
    const slopeDown = goDownPerDayAtMinRating / (cutoffValue - minRatingValue);
    const slopeAt = (r) => (r >= cutoffValue ? slopeUp : slopeDown);
    const dayChange = (r) => slopeAt(r) * (r - cutoffValue);
    const logActual = actualOutput.map(Math.log);

    // Loss and its exact gradient in one pass. A rating on day s affects every
    // later predicted price, so d(log P_t)/d(w_j) is accumulated over s <= t.
    function lossAndGradient(weights) {
        let logPredicted = logActual[0];
        let loss = 0;
        const dLogPredicted = new Array(numFeatures).fill(0);
        const gradient = new Array(numFeatures).fill(0);
        for (let t = 1; t < numDays; t++) {
            const x = featureMatrix[t];
            let rating = 0;
            for (let j = 0; j < numFeatures; j++) {
                rating += weights[j] * x[j];
            }
            const multiplier = 1 + dayChange(rating);
            if (!(multiplier > 0)) {
                return { loss: Infinity, gradient };
            }
            logPredicted += Math.log(multiplier);
            const k = slopeAt(rating) / multiplier;
            const error = logPredicted - logActual[t];
            loss += error * error;
            for (let j = 0; j < numFeatures; j++) {
                dLogPredicted[j] += k * x[j];
                gradient[j] += 2 * error * dLogPredicted[j];
            }
        }
        const n = numDays - 1;
        return { loss: loss / n, gradient: gradient.map((g) => g / n) };
    }

    let weights = projectToSimplex(initialWeights);
    let { loss, gradient } = lossAndGradient(weights);
    let step = stepSize;
    let iter = 0;
    let converged = false;
    while (iter < maxIter) {
        iter++;
        // Projected gradient step; halve the step until the loss does not increase.
        let nextWeights;
        let next;
        for (;;) {
            nextWeights = projectToSimplex(
                weights.map((w, j) => w - step * gradient[j]),
            );
            next = lossAndGradient(nextWeights);
            if (next.loss <= loss || step < 1e-12) {
                break;
            }
            step /= 2;
        }
        const moved = Math.sqrt(
            nextWeights.reduce((sum, w, j) => sum + (w - weights[j]) ** 2, 0),
        );
        const improvement = loss - next.loss;
        weights = nextWeights;
        loss = next.loss;
        gradient = next.gradient;
        step *= 1.5;
        if (
            moved < tolerance ||
            improvement < tolerance * Math.max(loss, 1e-12)
        ) {
            converged = true;
            break;
        }
    }

    return {
        weights,
        loss,
        rmsLogError: Math.sqrt(loss),
        iter,
        converged,
    };
}

export const IgnRegression = {
    functions: {
        ratings_path_gradient_descent,
    },
    utilities: {
        projectToSimplex,
    },
};
