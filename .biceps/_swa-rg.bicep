@description('Location of the resources')
param location string
@description('Branch deployed from')
param branch string
@description('Name of the app')
param appName string
@description('Custom domain to use, defaults to "peterjokumsen.com"')
param customDomain string = 'peterjokumsen.com'
@description('Subdomain to use, defaults to "{appName}"')
param subDomain string = ''
@description('Daily ingestion quota in GB for the Application Insights workspace. -1 means unlimited; decimals such as 0.05 are supported as a string and converted to a JSON number.')
@minLength(1)
@maxLength(20)
param dailyQuotaGb string = '-1'
@description('Application Insights telemetry sampling percentage (0-100).')
@minValue(0)
@maxValue(100)
param appInsightsSamplingPercentage int = 100
@description('Whether Azure Static Web Apps built-in staging environments are enabled.')
param stagingEnvironmentPolicy string = 'Enabled'

var subDomainToUse = subDomain == '' ? appName : subDomain
var swaName = '${appName}-static-web-app'
var tags = {
  app: appName
  domain: '${subDomainToUse}.${customDomain}'
}

module appInsights './_app-insights.bicep' = {
  name: '${deployment().name}-appInsights'
  params: {
    location: location
    tags: { app: 'insights' }
    workspaceName: '${appName}-insights-workspace'
    appInsightsName: '${appName}-insights'
    dailyQuotaGb: dailyQuotaGb
    samplingPercentage: appInsightsSamplingPercentage
  }
}

module staticWebApp './_static-web-app.bicep' = {
  name: '${deployment().name}-staticWebApp'
  params: {
    location: location
    branch: branch
    staticWebAppName: swaName
    tags: tags
    appInsightsId: appInsights.outputs.id
    appInsightsConnectionString: appInsights.outputs.connectionString
    appInsightsInstrumentationKey: appInsights.outputs.instrumentationKey
    stagingEnvironmentPolicy: stagingEnvironmentPolicy
  }
}

module dnsZone './_dns-zone.bicep' = {
  name: '${deployment().name}-dnsZone'
  scope: resourceGroup('peterjokumsen-dns-rg')
  params: {
    subDomain: subDomainToUse
    parentDomain: customDomain
    targetHostName: staticWebApp.outputs.defaultHostName
  }
}

/*
Manual step required to register custom domain for static web app.
Go to Azure Portal -> Static Web Apps -> {static-web-app} -> Custom Domains -> Add custom domain using subdomain used

> CNAME record is already created in ./_dns-zone.bicep
> Every attempt to automate so far has caused headaches, so leaving it as is for now.
> Problem for future me trying to add another application.
*/

output appInsightsConnectionString string = appInsights.outputs.connectionString

output staticWebAppDefaultHostName string = staticWebApp.outputs.defaultHostName // eg gentle-bush-0db02ce03.azurestaticapps.net
output staticWebAppId string = staticWebApp.outputs.id
output staticWebAppName string = staticWebApp.outputs.name
