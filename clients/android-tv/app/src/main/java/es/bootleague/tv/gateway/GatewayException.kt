package es.bootleague.tv.gateway

class GatewayException(
    message: String,
    val statusCode: Int = 0,
) : Exception(message)