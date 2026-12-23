# GEV uses the lmom convention k = -xi. Reflect minima only for the GEV.
# Log-normal and log-Pearson III require positive observations. LN3 shifts X.
log.density <- function(x, family, par) {
  if (family == "ln") return(dlnorm(x, par[1], par[2], log = TRUE))
  if (family == "ln3") return(dlnorm(x - par[1], par[2], par[3], log = TRUE))
  if (family == "norm") return(dnorm(x, par[1], par[2], log = TRUE))
  k <- par[3]
  if (family == "gev") {
    z <- (x - par[1]) / par[2]
    if (any(k * z >= 1)) return(-Inf)
    y <- if (abs(k) < 1e-8) z else -log1p(-k * z) / k
    return(-log(par[2]) + (k - 1) * y - exp(-y))
  }
  # The Jacobian keeps all log-likelihoods on the observed scale.
  y <- if (family == "lp") log(x) else x
  jac <- if (family == "lp") y else 0
  if (abs(k) < 1e-5) return(dnorm(y, par[1], par[2], log = TRUE) - jac)
  a <- 4 / k^2
  u <- a + 2 * (y - par[1]) / (par[2] * k)
  if (any(u <= 0)) return(-Inf)
  dgamma(u, a, log = TRUE) - log(abs(par[2] * k / 2)) - jac
} # log.density

# Match the first three central moments using the finite-third-moment branch.
gev.mom <- function(m, s, skew) {
  shape.error <- function(k) {
    if (abs(k) < 1e-5) return(1.1395471 - skew)
    g <- gamma(1 + (1:3) * k)
    sign(k) * (3 * g[1] * g[2] - g[3] - 2 * g[1]^3) /
      (g[2] - g[1]^2)^1.5 - skew
  } # shape.error
  k <- uniroot(shape.error, c(-0.33332, 6), tol = 1e-8)$root
  if (abs(k) < 1e-4) {
    scale <- s * sqrt(6) / pi
    return(c(m - 0.577215665 * scale, scale, 0))
  }
  scale <- s * abs(k) / sqrt(gamma(1 + 2 * k) - gamma(1 + k)^2)
  c(m + scale * expm1(lgamma(1 + k)) / k, scale, k)
} # gev.mom

# Profile the local likelihood over the log distance below the minimum.
# The global likelihood is unbounded at the endpoint. Reject boundary optima.
ln3.mle <- function(x, s) {
  xmin <- min(x)
  profile <- function(d) {
    y <- log((x - xmin) + s * exp(d))
    mean(y) + 0.5 * log(mean((y - mean(y))^2))
  } # profile
  grid <- seq(-12, 12, by = 0.5)
  loss <- vapply(grid, profile, numeric(1))
  i <- which(diff(sign(diff(loss))) == 2L) + 1L
  if (!length(i)) stop("Log-normal de tres parámetros sin máximo local interior. Prueba Pearson III.")
  i <- i[which.min(loss[i])]
  shift <- xmin - s * exp(optimize(profile, grid[i + c(-1, 1)], tol = 1e-7)$minimum)
  y <- log(x - shift)
  c(shift, mean(y), sqrt(mean((y - mean(y))^2)))
} # ln3.mle

fit.model <- function(x, family, method) {
  if (family %in% c("ln", "lp") && any(x <= 0))
    stop("El ajuste logarítmico exige valores positivos. Usa GEV sin eliminar ceros ni negativos.")
  y <- if (family %in% c("ln", "lp")) log(x) else x
  m <- mean(y)
  s <- sqrt(mean((y - m)^2))
  if (!is.finite(s) || s == 0) stop("La serie es constante o no válida.")
  if (method == "pwm") {
    # Sample L-moments from unbiased probability-weighted moments.
    l <- lmom::samlmu(if (family == "lp") y else x, nmom = 3)
    if (family == "gev") return(unname(lmom::pelgev(l)))
    if (family %in% c("lp", "pe3")) return(unname(lmom::pelpe3(l)))
    if (family == "norm") return(unname(lmom::pelnor(l)))
    if (family == "ln3") {
      if (l[3] <= 0) stop("La log-normal de tres parámetros exige asimetría L positiva.")
      return(unname(lmom::pelln3(l)))
    }
    sigma <- sqrt(2) * qnorm((1 + l[2] / l[1]) / 2)
    return(unname(c(log(l[1]) - sigma^2 / 2, sigma)))
  }
  if (method == "mom") {
    if (family == "ln") {
      v <- log1p(mean((x - mean(x))^2) / mean(x)^2)
      return(c(log(mean(x)) - v / 2, sqrt(v)))
    }
    skew <- mean(((y - m) / s)^3)
    if (family == "gev") return(gev.mom(m, s, skew))
    if (family == "norm") return(c(m, s))
    if (family == "ln3") {
      # Invert skew = CV^3 + 3 CV on the unshifted positive component.
      if (skew <= 0) stop("La log-normal de tres parámetros exige asimetría positiva.")
      cv <- 2 * sinh(asinh(skew / 2) / 3)
      v <- log1p(cv^2)
      return(c(m - s / cv, log(s / cv) - v / 2, sqrt(v)))
    }
    return(c(m, s, skew))
  }
  if (family %in% c("ln", "norm")) return(c(m, s))
  if (family == "ln3") return(ln3.mle(x, s))

  # Standardise location and log-scale for optimisation. Restrict to the
  # regular likelihood region to avoid singular endpoints in short samples.
  unpack <- function(b) {
    c(m + s * b[1], s * exp(b[2]), b[3])
  } # unpack
  objective <- function(b) {
    if ((family == "gev" && b[3] >= 0.5) ||
        (family %in% c("lp", "pe3") && abs(b[3]) >= sqrt(2))) return(1e50)
    value <- -sum(log.density(x, family, unpack(b)))
    if (is.finite(value)) value else 1e50
  } # objective
  start <- if (family == "gev") c(-0.45, -0.25, 0) else c(0, 0, 0)
  opt <- optim(start, objective, control = list(reltol = 1e-10, maxit = 800))
  if (opt$convergence != 0 || opt$value >= 1e50) stop("El ajuste MLE no convergió.")
  unpack(opt$par)
} # fit.model

# Keep the first occurrence date. The UI applies coverage to each full year.
annual.extremes <- function(values, first, start.month, low) {
  values[!is.finite(values)] <- NA_real_
  if (all(is.na(values))) return(numeric())
  dates <- as.Date(first) + seq_along(values) - 1L
  x <- zoo::zoo(values, dates)
  # daily2annual identifies the extreme function by its literal name.
  a <- if (low) hydroTSM::daily2annual(x, min, na.rm = FALSE, start.month = start.month) else
                hydroTSM::daily2annual(x, max, na.rm = FALSE, start.month = start.month)
  as.numeric(rbind(as.numeric(zoo::index(a)), as.numeric(a)))
} # annual.extremes

# Calibrate both tests and the return levels with one refit per sample.
frequency <- function(data, low, family, method, B = 199L, temperature = FALSE, confidence = NULL) {
  models <- c("gev", "lp", "ln", "ln3", "pe3", if (temperature) "norm")
  if (!family %in% models) stop("Distribución no disponible para esta variable.")
  n <- length(data)
  if (n < 10) stop("Se necesitan al menos 10 años válidos para ajustar una distribución.")
  reflect <- low && family == "gev"
  x <- sort(if (reflect) -data else data)
  par <- fit.model(x, family, method)
  density <- log.density(x, family, par)
  if (!all(is.finite(density)))
    stop("Hay valores fuera del soporte del ajuste. Prueba otro método o distribución.")
  quant <- function(p, theta = par) {
    switch(family, gev = lmom::quagev(p, theta), lp = exp(lmom::quape3(p, theta)),
           ln = qlnorm(p, theta[1], theta[2]), ln3 = lmom::qualn3(p, theta),
           pe3 = lmom::quape3(p, theta), norm = qnorm(p, theta[1], theta[2]))
  } # quant
  # Reflect GEV minima back to the original scale before taking percentiles.
  periods <- c(2, 5, 10, 20, 50, 100)
  prob <- if (low && !reflect) 1 / periods else 1 - 1 / periods
  returns <- function(theta) {
    if (reflect) -quant(prob, theta) else quant(prob, theta)
  } # returns
  statistic <- function(sample, theta) {
    f <- switch(family, gev = lmom::cdfgev(sample, theta),
                lp = lmom::cdfpe3(log(sample), theta), ln = plnorm(sample, theta[1], theta[2]),
                ln3 = lmom::cdfln3(sample, theta), pe3 = lmom::cdfpe3(sample, theta),
                norm = pnorm(sample, theta[1], theta[2]))
    i <- seq_len(n)
    c(ks = max(i / n - f, f - (i - 1) / n),
      ad = -n - mean((2 * i - 1) * (log(f) + log1p(-rev(f)))))
  } # statistic
  obs <- statistic(x, par)
  set.seed(422)
  sims <- replicate(B, tryCatch({
    sample <- sort(quant(runif(n)))
    theta <- fit.model(sample, family, method)
    c(statistic(sample, theta), returns(theta))
  }, error = function(e) rep(NA_real_, 2 + length(periods))))
  boot <- sims[-(1:2), , drop = FALSE]
  sims <- sims[1:2, , drop = FALSE]
  # A bootstrap sample outside its refitted support has infinite AD distance.
  # Keep it in the upper tail. Exclude only failed or undefined fits.
  valid <- rowSums(!is.na(sims))
  p <- (1 + rowSums(sims >= obs, na.rm = TRUE)) / (1 + valid)
  p[valid < 0.95 * B | !is.finite(obs)] <- NA_real_

  # Always score the same parameters used for both bootstrap tests.
  k <- length(par)
  criteria <- -2 * sum(density) + c(AIC = 2 * k, AICc = 2 * k * n / (n - k - 1), BIC = k * log(n))
  levels <- returns(par)
  # Pair ordered observations with fitted quantiles at Weibull positions.
  probs <- seq_len(n) / (n + 1)
  fitted <- if (reflect) -quant(1 - probs) else quant(probs)
  # The first nine values form the diagnostics shared by the table and detail view.
  result <- c(obs, p, valid, criteria, par, levels, fitted)
  if (is.null(confidence)) return(result)
  stopifnot(is.finite(confidence), confidence > 0, confidence < 1)
  # Pointwise percentiles conditional on successful refits. The UI flags
  # failures above 5%. Suppress intervals if most refits fail.
  ok <- colSums(!is.finite(boot)) == 0L
  limits <- matrix(NA_real_, 2, length(periods))
  if (sum(ok) > B / 2) {
    tails <- (1 + c(-confidence, confidence)) / 2
    limits <- apply(boot[, ok, drop = FALSE], 1, stats::quantile, probs = tails, type = 8)
  }
  c(result, sum(ok), limits[1, ], limits[2, ])
} # frequency

# Annual maxima of complete rolling accumulations, grouped by ending date.
idf <- function(p, first, coverage, ari) {
  dates <- as.Date(first) + seq_along(p) - 1L
  year <- as.integer(format(dates, "%Y"))
  starts <- as.Date(paste0(c(unique(year), max(year) + 1), "-01-01"))
  days <- as.numeric(diff(starts))
  periods <- c(1, 2, 5, 10, 25, 50, 100, 500)
  prob <- if (ari) exp(-1 / periods) else 1 - 1 / periods
  result <- numeric()
  for (d in 1:3) {
    totals <- stats::filter(p, rep(1, d), sides = 1)
    counts <- as.numeric(rowsum(+is.finite(as.numeric(totals)), year))
    maxima <- suppressWarnings(tapply(as.numeric(totals), year, max, na.rm = TRUE))
    x <- maxima[counts > 0 & counts * 100 >= coverage * days]
    if (length(x) < 10 || length(unique(x)) < 2)
      stop("Se requieren 10 años válidos con máximos distintos para la duración de ", d, " día(s).")
    par <- fit.model(as.numeric(x), "gev", "pwm")
    # The annual-exceedance convention has no interior quantile at T = 1.
    levels <- rep(NA_real_, length(prob))
    levels[prob > 0] <- lmom::quagev(prob[prob > 0], par) / d
    levels[!is.finite(levels) | levels < 0] <- NA_real_
    result <- c(result, length(x), levels)
  }
  result
} # idf

# Standardise complete monthly accumulations separately for each calendar month.
drought <- function(values, months, years, first, last, balance) {
  z <- rep(NA_real_, length(values))
  for (m in 1:12) {
    idx <- which(months == m & is.finite(values))
    x <- values[idx[years[idx] >= first & years[idx] <= last]]
    if (length(x) < 10 || length(unique(x)) < 3) next
    if (balance) {
      par <- lmom::pelglo(lmom::samlmu(x, nmom = 3))
      prob <- lmom::cdfglo(values[idx], par)
    } else {
      # Mixed gamma distribution with an empirical mass at zero.
      wet <- x[x > 0]
      if (length(unique(wet)) < 2) next
      par <- lmom::pelgam(lmom::samlmu(wet, nmom = 2))
      zero <- mean(x == 0)
      prob <- zero + (1 - zero) * lmom::cdfgam(values[idx], par)
    }
    z[idx] <- qnorm(prob)
  }
  z[!is.finite(z)] <- NA_real_
  z
} # drought

# Exact two-sided null for short series, conditional on the observed ties.
# Inserting each new group of equal values adds a Wilcoxon inversion count.
mk.exact <- function(s, sizes) {
  prob <- 1
  seen <- sizes[1]
  for (m in sizes[-1]) {
    mass <- stats::dwilcox(0:(seen * m), seen, m)
    next.prob <- numeric(length(prob) + length(mass) - 1L)
    for (i in seq_along(mass)) {
      j <- seq_along(prob) + i - 1L
      next.prob[j] <- next.prob[j] + mass[i] * prob
    }
    prob <- next.prob
    seen <- seen + m
  }
  # S is the number of comparable pairs minus twice the inversions.
  pairs <- length(prob) - 1L
  min(1, sum(prob[abs(pairs - 2 * (0:pairs)) >= abs(s)]))
} # mk.exact

# Rows are valid annual observations in chronological order. Centre the
# fitted line on the first observed year to avoid a remote intercept.
annual.trend <- function(year, x) {
  n <- length(x)
  if (n < 2L) return(rep(NA_real_, 5L))
  stopifnot(all(diff(year) > 0), all(is.finite(x)))
  pairs <- utils::combn(n, 2L)
  i <- pairs[1, ]
  j <- pairs[2, ]
  delta <- x[j] - x[i]
  slope <- stats::median(delta / (year[j] - year[i]))
  level <- stats::median(x - slope * (year - year[1]))
  s <- sum(sign(delta))
  sizes <- tabulate(match(x, unique(x)))
  if (length(sizes) == 1L) return(c(slope, level, s, NA_real_, NA_real_))

  # Kendall's tau-b and a tie-corrected variance for unique calendar years.
  tau <- s / sqrt(length(delta) * sum(delta != 0))
  p <- NA_real_
  if (n >= 10L) {
    variance <- (n * (n - 1) * (2 * n + 5) -
                 sum(sizes * (sizes - 1) * (2 * sizes + 5))) / 18
    z <- max(abs(s) - 1, 0) / sqrt(variance)
    p <- 2 * stats::pnorm(-z)
  } else if (n >= 3L) {
    p <- mk.exact(s, sizes)
  }
  c(slope, level, s, tau, p)
} # annual.trend

# One webR call per station. Adjust only the tests that could be performed.
station.trends <- function(year, x, counts) {
  group <- rep(seq_along(counts), counts)
  results <- vapply(split(seq_along(x), group), function(i) {
    annual.trend(year[i], x[i])
  }, numeric(5))
  adjusted <- rep(NA_real_, ncol(results))
  ok <- is.finite(results[5, ])
  adjusted[ok] <- stats::p.adjust(results[5, ok], method = "BH")
  as.numeric(rbind(results, adjusted))
} # station.trends
