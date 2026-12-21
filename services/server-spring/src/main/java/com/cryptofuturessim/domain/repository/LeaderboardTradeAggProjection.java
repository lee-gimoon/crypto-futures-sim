package com.cryptofuturessim.domain.repository;

public interface LeaderboardTradeAggProjection {

    String getUserId();

    double getRealizedPnl();

    long getTotalTrades();

    long getClosingTrades();

    long getWinCount();
}
