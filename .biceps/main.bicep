targetScope = 'subscription'

@description('Location of the resources')
param location string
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

var resourceGroupName = '${appName}-swa-rg'

resource newRg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
}

module allSwaResources './_swa-rg.bicep' = {
  name: '${deployment().name}-swaResources'
  scope: newRg
  params: {
    location: location
    branch: 'main'
    appName: appName
    customDomain: customDomain
    subDomain: subDomain
    dailyQuotaGb: dailyQuotaGb
    appInsightsSamplingPercentage: appInsightsSamplingPercentage
    stagingEnvironmentPolicy: stagingEnvironmentPolicy
  }
}
