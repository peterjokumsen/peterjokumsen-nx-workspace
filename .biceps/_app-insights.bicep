param location string
param tags object
param workspaceName string = 'appInsightsWorkspace'
param appInsightsName string = 'appInsights'
@description('Daily ingestion quota in GB for the Log Analytics workspace. -1 means unlimited; decimals such as 0.05 are supported as a string and converted to a JSON number.')
@minLength(1)
@maxLength(20)
param dailyQuotaGb string = '-1'
@description('Application Insights telemetry sampling percentage (0-100).')
@minValue(0)
@maxValue(100)
param samplingPercentage int = 100

// https://learn.microsoft.com/en-us/azure/templates/microsoft.operationalinsights/workspaces?pivots=deployment-language-bicep
resource workspace 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: workspaceName
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: {
      dailyQuotaGb: json(dailyQuotaGb)
    }
  }
}

// https://learn.microsoft.com/en-us/azure/templates/microsoft.insights/components?pivots=deployment-language-bicep
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: appInsightsName
  location: location
  kind: 'other'
  properties: {
    Application_Type: 'web'
    Flow_Type: 'Bluefield'
    WorkspaceResourceId: workspace.id
    RetentionInDays: 90
    Request_Source: 'rest'
    IngestionMode: 'LogAnalytics'
    SamplingPercentage: samplingPercentage
    publicNetworkAccessForIngestion: 'Enabled'
    publicNetworkAccessForQuery: 'Enabled'
  }
}

resource appInsightsResource 'Microsoft.Insights/components@2020-02-02' existing = {
  name: appInsightsName
}

output id string = appInsights.id
output name string = appInsights.name
output connectionString string = appInsightsResource.properties.ConnectionString
output instrumentationKey string = appInsightsResource.properties.InstrumentationKey
