# The browser provides columns aligned on the same daily calendar, with gaps as NaN.
course.plot <- function(mode, first, values, ids, month = 4L, solid = 1, details = FALSE) {
  dates <- as.Date(first) + seq_len(length(values) / length(ids)) - 1
  x <- matrix(values, ncol = length(ids))
  colnames(x) <- ids
  x[!is.finite(x)] <- NA_real_
  if (!any(complete.cases(x))) stop("No hay observaciones simultáneas en estas fechas.")
  par(family = "sans", fg = "#52687a", col.axis = "#294153", col.lab = "#294153",
      col.main = "#133549", las = 1)
  if (mode == "original") {
    # Keep the original calendar. Missing values are never interpolated.
    hydroTSM::plot_pq(zoo::zoo(x[, "p"], dates), zoo::zoo(x[, "q"], dates),
                      ptype = "original", na.fill = "remove", main = "Precipitación y caudal diarios",
                      xlab = "", ylab = c("P [mm]", "Q [m³/s]"), p.col = "#4386d6",
                      q.col = "#00786e", q.cex = 0.2, labels.p.dy = 0)
    if (!details) return(sum(complete.cases(x)))
  }

  # Require every calendar day of a month for all selected series. This avoids
  # treating a partial rainfall total as a full month or an empty month as zero.
  key <- format(dates, "%Y-%m")
  starts <- as.Date(paste0(unique(key), "-01"))
  days <- diff(c(starts, seq(tail(starts, 1), by = "month", length.out = 2)[2]))
  valid <- as.numeric(rowsum(+complete.cases(x), key)) == as.numeric(days)
  counts <- tabulate(as.integer(format(starts[valid], "%m")), nbins = 12)
  # One calendar month per row, with identical support for all columns.
  sums <- rowsum(x, key, na.rm = TRUE)
  monthly <- sums / as.numeric(days)
  monthly[, 1] <- sums[, 1]
  if (mode == "climate") {
    if (!"tmean" %in% ids) monthly <- cbind(monthly, tmean = rowMeans(monthly[, c("tmn", "tmx")]))
    if (!"tmn" %in% ids) monthly <- cbind(monthly, tmn = NA_real_, tmx = NA_real_)
    monthly <- monthly[, c("pcp", "tmn", "tmean", "tmx"), drop = FALSE]
  }
  means <- matrix(NA_real_, 12, ncol(monthly))
  month.id <- as.integer(format(starts, "%m"))
  for (i in which(counts > 0)) {
    use <- valid & month.id == i
    means[i, ] <- colMeans(monthly[use, , drop = FALSE])
  }
  if (mode == "original") return(c(counts, means, sum(complete.cases(x))))
  if (any(counts == 0)) stop("Faltan meses completos en común. Amplía el período o cambia la selección.")
  # hydroTSM rotates the groups from the first observed month, which may
  # differ from January for a user-selected interval.
  rotation <- function(start) {
    (month - as.integer(format(start, "%m"))) %% 12 + 1L
  } # rotation
  if (mode == "monthly") {
    # plot_pq computes monthly totals, means, medians and quartiles internally.
    keep <- valid[match(key, unique(key))]
    p <- zoo::zoo(x[keep, "p"], dates[keep])
    q <- zoo::zoo(x[keep, "q"], dates[keep])
    hydroTSM::plot_pq(p, q, ptype = "monthly", start.month = rotation(dates[keep][1]), labels = FALSE,
                      main = "Régimen mensual", ylab = c("P [mm]", "Q [m³/s]"),
                      p.col = "#82c6ee", q.col = "#00786e", labels.p.dy = 0)
  } else {
    # Classify precipitation on the daily calendar. Compensate for the
    # single year divisor used internally by climograph when months are missing.
    x[!valid[match(key, unique(key))], ] <- NA_real_
    groups <- format(dates, "%m")
    nyears <- hydroTSM::yip(from = dates[1], to = tail(dates, 1), out.type = "nmbr")
    normals <- rowsum(x[, "pcp"], groups, na.rm = TRUE) / counts
    x[, "pcp"] <- x[, "pcp"] * nyears / counts[as.integer(groups)]
    inputs <- list()
    for (id in ids) inputs[[id]] <- zoo::zoo(x[, id], dates)
    do.call(hydroTSM::climograph, c(inputs, list(
      start.month = rotation(dates[1]), pcp.solid.thr = solid, pcp.solid.col = "#235898",
      main = "Climograma mensual", pcp.label = "Precipitación [mm]",
      tmean.label = "Temperatura [°C]", pcp.col = "#a3d8f2", tmean.col = "#ae481c",
      tmn.col = "#215aa9", tmx.col = "#c12f50", plot.pcp.probs = FALSE,
      plot.temp.probs = FALSE, pcp.ylim = c(0, max(2, 1.2 * max(normals[, 1]))),
      tmean.labels = FALSE, tmn.labels = FALSE, tmx.labels = FALSE)))
  }
  if (details) c(counts, means) else counts
} # course.plot

# Reproduce the daily/monthly hydroplot layout with independent panels.
# The monthly series uses the same completeness rule as the fact sheet.
explore.plot <- function(first, daily, monthly, scale, kind, unit, title) {
  scales <- if (scale == "both") c("daily", "monthly") else scale
  kinds <- if (kind == "all") c("ts", "box", "hist") else kind
  par(mfrow = c(length(scales), length(kinds)), mar = c(4, 4.4, 3, 1), oma = c(0, 0, 2, 0),
      mgp = c(2.6, 0.7, 0), family = "sans", fg = "#405e73", col.axis = "#405e73",
      col.lab = "#284759", col.main = "#14384d", las = 1, cex = 0.94)
  for (freq in scales) {
    day <- freq == "daily"
    x <- if (day) daily else monthly
    dates <- if (day) as.Date(first) + seq_along(x) - 1L else
      seq(as.Date(format(as.Date(first), "%Y-%m-01")), by = "month", length.out = length(x))
    x[!is.finite(x)] <- NA_real_
    for (type in kinds) {
      heading <- paste(if (day) "Diaria" else "Mensual", "·",
                       switch(type, ts = "Serie temporal", box = "Boxplot", hist = "Histograma"))
      if (all(is.na(x))) {
        plot.new()
        title(main = heading)
        text(0.5, 0.5, "Sin datos completos")
      } else if (type == "ts") {
        plot(dates, x, type = "n", main = heading, ylab = unit, xlab = "Fecha", xaxt = "n")
        ticks <- unique(round(seq(1, length(x), length.out = if (kind == "all") 4 else 6)))
        axis(1, dates[ticks], format(dates[ticks], if (day) "%d/%m/%y" else "%m/%Y"), cex.axis = 0.86)
        grid(col = "#d8e5ed")
        lines(dates, x, col = "#1266b0", lwd = 1.2)
        points(dates, x, pch = 16, col = "#1266b0", cex = if (length(x) < 100) 0.65 else 0.28)
      } else if (type == "box") {
        group <- if (day) format(dates, "%Y") else factor(format(dates, "%m"), levels = sprintf("%02d", 1:12))
        boxes <- split(x, group)
        labels <- if (day) names(boxes) else c("Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic")
        boxplot(boxes, main = heading, ylab = unit, xlab = if (day) "Año" else "Mes", xaxt = "n",
                col = "#a4dced", border = "#184b60", outcex = 0.4, outpch = 16)
        axis(1, seq_along(labels), labels, cex.axis = 0.85)
      } else {
        hist(x[is.finite(x)], freq = FALSE, main = heading, xlab = unit, ylab = "Densidad",
             col = "#a4dced", border = "#184b60")
      }
    }
  }
  mtext(title, outer = TRUE, font = 2, col = "#14384d")
  invisible(1)
} # explore.plot
